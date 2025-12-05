pragma solidity ^0.8.24;

import { FHE, euint32, ebool } from "@fhevm/solidity/lib/FHE.sol";
import { SepoliaConfig } from "@fhevm/solidity/config/ZamaConfig.sol";

contract ReFiVCFhe is SepoliaConfig {
    using FHE for euint32;
    using FHE for ebool;

    address public owner;
    mapping(address => bool) public isProvider;
    mapping(address => uint256) public lastSubmissionTime;
    mapping(address => uint256) public lastDecryptionRequestTime;
    uint256 public cooldownSeconds;
    bool public paused;

    struct ImpactData {
        euint32 impactScore; // Encrypted impact score
        euint32 capitalEfficiency; // Encrypted capital efficiency metric
        euint32 riskFactor; // Encrypted risk factor
        euint32 potentialImpact; // Encrypted potential impact
    }
    mapping(uint256 => ImpactData) public batchImpactData; // batchId => ImpactData
    mapping(uint256 => bool) public batchExists;

    struct DecryptionContext {
        uint256 batchId;
        bytes32 stateHash;
        bool processed;
    }
    mapping(uint256 => DecryptionContext) public decryptionContexts;

    uint256 public currentBatchId;
    bool public currentBatchOpen;

    event OwnershipTransferred(address indexed previousOwner, address indexed newOwner);
    event ProviderAdded(address indexed provider);
    event ProviderRemoved(address indexed provider);
    event CooldownSecondsSet(uint256 oldCooldownSeconds, uint256 newCooldownSeconds);
    event ContractPaused(address indexed account);
    event ContractUnpaused(address indexed account);
    event BatchOpened(uint256 indexed batchId);
    event BatchClosed(uint256 indexed batchId);
    event ImpactDataSubmitted(address indexed provider, uint256 indexed batchId);
    event DecryptionRequested(uint256 indexed requestId, uint256 indexed batchId);
    event DecryptionCompleted(uint256 indexed requestId, uint256 indexed batchId, uint256 impactScore, uint256 capitalEfficiency, uint256 riskFactor, uint256 potentialImpact);

    error NotOwner();
    error NotProvider();
    error Paused();
    error CooldownActive();
    error BatchNotOpen();
    error BatchDoesNotExist();
    error ReplayAttempt();
    error StateMismatch();
    error InvalidBatchId();

    modifier onlyOwner() {
        if (msg.sender != owner) revert NotOwner();
        _;
    }

    modifier onlyProvider() {
        if (!isProvider[msg.sender]) revert NotProvider();
        _;
    }

    modifier whenNotPaused() {
        if (paused) revert Paused();
        _;
    }

    modifier respectCooldown(address _address, uint256 _lastTime, string memory _action) {
        if (block.timestamp < _lastTime + cooldownSeconds) revert CooldownActive();
        _;
    }

    constructor() {
        owner = msg.sender;
        isProvider[owner] = true;
        cooldownSeconds = 60; // Default cooldown: 1 minute
        currentBatchId = 1; // Start with batch ID 1
        currentBatchOpen = false;
        emit ProviderAdded(owner);
    }

    function transferOwnership(address newOwner) public onlyOwner {
        address oldOwner = owner;
        owner = newOwner;
        emit OwnershipTransferred(oldOwner, newOwner);
    }

    function addProvider(address provider) public onlyOwner {
        if (!isProvider[provider]) {
            isProvider[provider] = true;
            emit ProviderAdded(provider);
        }
    }

    function removeProvider(address provider) public onlyOwner {
        if (isProvider[provider]) {
            isProvider[provider] = false;
            emit ProviderRemoved(provider);
        }
    }

    function setCooldownSeconds(uint256 newCooldownSeconds) public onlyOwner {
        uint256 oldCooldownSeconds = cooldownSeconds;
        cooldownSeconds = newCooldownSeconds;
        emit CooldownSecondsSet(oldCooldownSeconds, newCooldownSeconds);
    }

    function pause() public onlyOwner whenNotPaused {
        paused = true;
        emit ContractPaused(msg.sender);
    }

    function unpause() public onlyOwner {
        if (!paused) revert Paused();
        paused = false;
        emit ContractUnpaused(msg.sender);
    }

    function openBatch() public onlyOwner whenNotPaused {
        if (currentBatchOpen) {
            currentBatchId++;
        }
        currentBatchOpen = true;
        emit BatchOpened(currentBatchId);
    }

    function closeBatch() public onlyOwner whenNotPaused {
        if (!currentBatchOpen) revert BatchNotOpen();
        currentBatchOpen = false;
        emit BatchClosed(currentBatchId);
    }

    function submitImpactData(
        euint32 _impactScore,
        euint32 _capitalEfficiency,
        euint32 _riskFactor,
        euint32 _potentialImpact
    ) external onlyProvider whenNotPaused respectCooldown(msg.sender, lastSubmissionTime[msg.sender], "submission") {
        if (!currentBatchOpen) revert BatchNotOpen();

        _initIfNeeded(_impactScore);
        _initIfNeeded(_capitalEfficiency);
        _initIfNeeded(_riskFactor);
        _initIfNeeded(_potentialImpact);

        batchImpactData[currentBatchId] = ImpactData({
            impactScore: _impactScore,
            capitalEfficiency: _capitalEfficiency,
            riskFactor: _riskFactor,
            potentialImpact: _potentialImpact
        });
        batchExists[currentBatchId] = true;

        lastSubmissionTime[msg.sender] = block.timestamp;
        emit ImpactDataSubmitted(msg.sender, currentBatchId);
    }

    function requestBatchDecryption(uint256 batchId) external whenNotPaused respectCooldown(msg.sender, lastDecryptionRequestTime[msg.sender], "decryption request") {
        if (!batchExists[batchId]) revert BatchDoesNotExist();

        ImpactData storage data = batchImpactData[batchId];

        // 1. Prepare Ciphertexts
        bytes32[] memory cts = new bytes32[](4);
        cts[0] = data.impactScore.toBytes32();
        cts[1] = data.capitalEfficiency.toBytes32();
        cts[2] = data.riskFactor.toBytes32();
        cts[3] = data.potentialImpact.toBytes32();

        // 2. Compute State Hash
        bytes32 stateHash = _hashCiphertexts(cts);

        // 3. Request Decryption
        uint256 requestId = FHE.requestDecryption(cts, this.myCallback.selector);

        // 4. Store Context
        decryptionContexts[requestId] = DecryptionContext({ batchId: batchId, stateHash: stateHash, processed: false });

        lastDecryptionRequestTime[msg.sender] = block.timestamp;
        emit DecryptionRequested(requestId, batchId);
    }

    function myCallback(uint256 requestId, bytes memory cleartexts, bytes memory proof) public {
        DecryptionContext storage ctx = decryptionContexts[requestId];

        // 5a. Replay Guard
        if (ctx.processed) revert ReplayAttempt();

        // 5b. State Verification
        ImpactData storage data = batchImpactData[ctx.batchId];
        bytes32[] memory currentCts = new bytes32[](4);
        currentCts[0] = data.impactScore.toBytes32();
        currentCts[1] = data.capitalEfficiency.toBytes32();
        currentCts[2] = data.riskFactor.toBytes32();
        currentCts[3] = data.potentialImpact.toBytes32();

        bytes32 currentHash = _hashCiphertexts(currentCts);
        if (currentHash != ctx.stateHash) revert StateMismatch();
        // Security: Ensures the ciphertexts haven't changed since the decryption was requested.

        // 5c. Proof Verification
        FHE.checkSignatures(requestId, cleartexts, proof);

        // 5d. Decode & Finalize
        uint256 impactScore = abi.decode(cleartexts.slice(0, 32), (uint256));
        uint256 capitalEfficiency = abi.decode(cleartexts.slice(32, 32), (uint256));
        uint256 riskFactor = abi.decode(cleartexts.slice(64, 32), (uint256));
        uint256 potentialImpact = abi.decode(cleartexts.slice(96, 32), (uint256));

        ctx.processed = true;
        emit DecryptionCompleted(requestId, ctx.batchId, impactScore, capitalEfficiency, riskFactor, potentialImpact);
    }

    function _hashCiphertexts(bytes32[] memory cts) internal pure returns (bytes32) {
        return keccak256(abi.encode(cts, address(this)));
    }

    function _initIfNeeded(euint32 value) internal {
        if (!value.isInitialized()) {
            value = FHE.asEuint32(0);
        }
    }

    function _initIfNeeded(ebool value) internal {
        if (!value.isInitialized()) {
            value = FHE.asEbool(false);
        }
    }

    function _requireInitialized(euint32 value) internal pure {
        if (!value.isInitialized()) revert("euint32 not initialized");
    }

    function _requireInitialized(ebool value) internal pure {
        if (!value.isInitialized()) revert("ebool not initialized");
    }
}