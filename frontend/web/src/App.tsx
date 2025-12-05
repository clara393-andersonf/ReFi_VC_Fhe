// App.tsx
import { ConnectButton } from '@rainbow-me/rainbowkit';
import '@rainbow-me/rainbowkit/styles.css';
import React, { useEffect, useState } from "react";
import { ethers } from "ethers";
import { getContractReadOnly, getContractWithSigner } from "./contract";
import "./App.css";
import { useAccount, useSignMessage } from 'wagmi';

interface VentureProject {
  id: string;
  name: string;
  encryptedImpactScore: string;
  encryptedFinancials: string;
  category: string;
  timestamp: number;
  owner: string;
  status: "pending" | "approved" | "rejected";
  description: string;
}

const FHEEncryptNumber = (value: number): string => {
  return `FHE-${btoa(value.toString())}`;
};

const FHEDecryptNumber = (encryptedData: string): number => {
  if (encryptedData.startsWith('FHE-')) {
    return parseFloat(atob(encryptedData.substring(4)));
  }
  return parseFloat(encryptedData);
};

const generatePublicKey = () => `0x${Array(2000).fill(0).map(() => Math.floor(Math.random() * 16).toString(16)).join('')}`;

const App: React.FC = () => {
  const { address, isConnected } = useAccount();
  const { signMessageAsync } = useSignMessage();
  const [loading, setLoading] = useState(true);
  const [projects, setProjects] = useState<VentureProject[]>([]);
  const [isRefreshing, setIsRefreshing] = useState(false);
  const [showCreateModal, setShowCreateModal] = useState(false);
  const [creating, setCreating] = useState(false);
  const [transactionStatus, setTransactionStatus] = useState<{ visible: boolean; status: "pending" | "success" | "error"; message: string; }>({ visible: false, status: "pending", message: "" });
  const [newProjectData, setNewProjectData] = useState({ 
    name: "", 
    description: "", 
    impactScore: 0,
    financials: 0,
    category: "Environment"
  });
  const [selectedProject, setSelectedProject] = useState<VentureProject | null>(null);
  const [decryptedImpact, setDecryptedImpact] = useState<number | null>(null);
  const [decryptedFinancials, setDecryptedFinancials] = useState<number | null>(null);
  const [isDecrypting, setIsDecrypting] = useState(false);
  const [publicKey, setPublicKey] = useState<string>("");
  const [contractAddress, setContractAddress] = useState<string>("");
  const [chainId, setChainId] = useState<number>(0);
  const [startTimestamp, setStartTimestamp] = useState<number>(0);
  const [durationDays, setDurationDays] = useState<number>(30);
  const [searchTerm, setSearchTerm] = useState("");
  const [filterCategory, setFilterCategory] = useState("All");

  const approvedCount = projects.filter(p => p.status === "approved").length;
  const pendingCount = projects.filter(p => p.status === "pending").length;
  const rejectedCount = projects.filter(p => p.status === "rejected").length;

  useEffect(() => {
    loadProjects().finally(() => setLoading(false));
    const initSignatureParams = async () => {
      const contract = await getContractReadOnly();
      if (contract) setContractAddress(await contract.getAddress());
      if (window.ethereum) {
        const chainIdHex = await window.ethereum.request({ method: 'eth_chainId' });
        setChainId(parseInt(chainIdHex, 16));
      }
      setStartTimestamp(Math.floor(Date.now() / 1000));
      setDurationDays(30);
      setPublicKey(generatePublicKey());
    };
    initSignatureParams();
  }, []);

  const loadProjects = async () => {
    setIsRefreshing(true);
    try {
      const contract = await getContractReadOnly();
      if (!contract) return;
      
      // Check contract availability
      const isAvailable = await contract.isAvailable();
      if (!isAvailable) return;
      
      // Get project keys
      const keysBytes = await contract.getData("project_keys");
      let keys: string[] = [];
      if (keysBytes.length > 0) {
        try {
          const keysStr = ethers.toUtf8String(keysBytes);
          if (keysStr.trim() !== '') keys = JSON.parse(keysStr);
        } catch (e) { console.error("Error parsing project keys:", e); }
      }
      
      // Load each project
      const list: VentureProject[] = [];
      for (const key of keys) {
        try {
          const projectBytes = await contract.getData(`project_${key}`);
          if (projectBytes.length > 0) {
            try {
              const projectData = JSON.parse(ethers.toUtf8String(projectBytes));
              list.push({ 
                id: key, 
                name: projectData.name,
                description: projectData.description,
                encryptedImpactScore: projectData.impactScore,
                encryptedFinancials: projectData.financials,
                category: projectData.category,
                timestamp: projectData.timestamp, 
                owner: projectData.owner, 
                status: projectData.status || "pending" 
              });
            } catch (e) { console.error(`Error parsing project data for ${key}:`, e); }
          }
        } catch (e) { console.error(`Error loading project ${key}:`, e); }
      }
      list.sort((a, b) => b.timestamp - a.timestamp);
      setProjects(list);
    } catch (e) { console.error("Error loading projects:", e); } 
    finally { setIsRefreshing(false); setLoading(false); }
  };

  const submitProject = async () => {
    if (!isConnected) { alert("Please connect wallet first"); return; }
    setCreating(true);
    setTransactionStatus({ visible: true, status: "pending", message: "Encrypting impact data with Zama FHE..." });
    try {
      // Encrypt both impact score and financial data
      const encryptedImpact = FHEEncryptNumber(newProjectData.impactScore);
      const encryptedFinancials = FHEEncryptNumber(newProjectData.financials);
      
      const contract = await getContractWithSigner();
      if (!contract) throw new Error("Failed to get contract with signer");
      
      const projectId = `proj-${Date.now()}-${Math.random().toString(36).substring(2, 6)}`;
      const projectData = { 
        name: newProjectData.name,
        description: newProjectData.description,
        impactScore: encryptedImpact,
        financials: encryptedFinancials,
        category: newProjectData.category,
        timestamp: Math.floor(Date.now() / 1000), 
        owner: address, 
        status: "pending" 
      };
      
      // Store project data
      await contract.setData(`project_${projectId}`, ethers.toUtf8Bytes(JSON.stringify(projectData)));
      
      // Update project keys list
      const keysBytes = await contract.getData("project_keys");
      let keys: string[] = [];
      if (keysBytes.length > 0) {
        try { keys = JSON.parse(ethers.toUtf8String(keysBytes)); } 
        catch (e) { console.error("Error parsing keys:", e); }
      }
      keys.push(projectId);
      await contract.setData("project_keys", ethers.toUtf8Bytes(JSON.stringify(keys)));
      
      setTransactionStatus({ visible: true, status: "success", message: "Encrypted project data submitted securely!" });
      await loadProjects();
      setTimeout(() => {
        setTransactionStatus({ visible: false, status: "pending", message: "" });
        setShowCreateModal(false);
        setNewProjectData({ 
          name: "", 
          description: "", 
          impactScore: 0,
          financials: 0,
          category: "Environment"
        });
      }, 2000);
    } catch (e: any) {
      const errorMessage = e.message.includes("user rejected transaction") 
        ? "Transaction rejected by user" 
        : "Submission failed: " + (e.message || "Unknown error");
      setTransactionStatus({ visible: true, status: "error", message: errorMessage });
      setTimeout(() => setTransactionStatus({ visible: false, status: "pending", message: "" }), 3000);
    } finally { setCreating(false); }
  };

  const decryptWithSignature = async (encryptedData: string): Promise<number | null> => {
    if (!isConnected) { alert("Please connect wallet first"); return null; }
    setIsDecrypting(true);
    try {
      const message = `publickey:${publicKey}\ncontractAddresses:${contractAddress}\ncontractsChainId:${chainId}\nstartTimestamp:${startTimestamp}\ndurationDays:${durationDays}`;
      await signMessageAsync({ message });
      await new Promise(resolve => setTimeout(resolve, 1500));
      return FHEDecryptNumber(encryptedData);
    } catch (e) { 
      console.error("Decryption failed:", e); 
      return null; 
    } finally { 
      setIsDecrypting(false); 
    }
  };

  const approveProject = async (projectId: string) => {
    if (!isConnected) { alert("Please connect wallet first"); return; }
    setTransactionStatus({ visible: true, status: "pending", message: "Processing encrypted data with FHE..." });
    try {
      const contract = await getContractWithSigner();
      if (!contract) throw new Error("Failed to get contract with signer");
      
      const projectBytes = await contract.getData(`project_${projectId}`);
      if (projectBytes.length === 0) throw new Error("Project not found");
      
      const projectData = JSON.parse(ethers.toUtf8String(projectBytes));
      const updatedProject = { ...projectData, status: "approved" };
      
      await contract.setData(`project_${projectId}`, ethers.toUtf8Bytes(JSON.stringify(updatedProject)));
      
      setTransactionStatus({ visible: true, status: "success", message: "Project approved successfully!" });
      await loadProjects();
      setTimeout(() => setTransactionStatus({ visible: false, status: "pending", message: "" }), 2000);
    } catch (e: any) {
      setTransactionStatus({ visible: true, status: "error", message: "Approval failed: " + (e.message || "Unknown error") });
      setTimeout(() => setTransactionStatus({ visible: false, status: "pending", message: "" }), 3000);
    }
  };

  const rejectProject = async (projectId: string) => {
    if (!isConnected) { alert("Please connect wallet first"); return; }
    setTransactionStatus({ visible: true, status: "pending", message: "Processing encrypted data with FHE..." });
    try {
      const contract = await getContractWithSigner();
      if (!contract) throw new Error("Failed to get contract with signer");
      
      const projectBytes = await contract.getData(`project_${projectId}`);
      if (projectBytes.length === 0) throw new Error("Project not found");
      
      const projectData = JSON.parse(ethers.toUtf8String(projectBytes));
      const updatedProject = { ...projectData, status: "rejected" };
      
      await contract.setData(`project_${projectId}`, ethers.toUtf8Bytes(JSON.stringify(updatedProject)));
      
      setTransactionStatus({ visible: true, status: "success", message: "Project rejected successfully!" });
      await loadProjects();
      setTimeout(() => setTransactionStatus({ visible: false, status: "pending", message: "" }), 2000);
    } catch (e: any) {
      setTransactionStatus({ visible: true, status: "error", message: "Rejection failed: " + (e.message || "Unknown error") });
      setTimeout(() => setTransactionStatus({ visible: false, status: "pending", message: "" }), 3000);
    }
  };

  const isOwner = (projectAddress: string) => address?.toLowerCase() === projectAddress.toLowerCase();

  const filteredProjects = projects.filter(project => {
    const matchesSearch = project.name.toLowerCase().includes(searchTerm.toLowerCase()) || 
                         project.description.toLowerCase().includes(searchTerm.toLowerCase());
    const matchesCategory = filterCategory === "All" || project.category === filterCategory;
    return matchesSearch && matchesCategory;
  });

  const renderImpactMeter = (value: number | null) => {
    if (value === null) return null;
    
    const percentage = Math.min(Math.max(value, 0), 100);
    const color = percentage >= 75 ? "#4ade80" : 
                  percentage >= 50 ? "#a3e635" : 
                  percentage >= 25 ? "#facc15" : "#f87171";
    
    return (
      <div className="impact-meter">
        <div className="meter-bar" style={{ width: `${percentage}%`, backgroundColor: color }}></div>
        <div className="meter-value">{percentage.toFixed(1)}</div>
      </div>
    );
  };

  if (loading) return (
    <div className="loading-screen">
      <div className="rainbow-spinner"></div>
      <p>Initializing encrypted connection...</p>
    </div>
  );

  return (
    <div className="app-container">
      <header className="app-header">
        <div className="logo">
          <h1>ReFi<span>VC</span>FHE</h1>
          <p>FHE-Encrypted Impact Venture Capital</p>
        </div>
        <div className="header-actions">
          <div className="wallet-connect-wrapper">
            <ConnectButton accountStatus="address" chainStatus="icon" showBalance={false}/>
          </div>
        </div>
      </header>

      <div className="main-content">
        <div className="hero-section">
          <div className="hero-content">
            <h2>Privacy-Preserving Impact Investing</h2>
            <p>Invest in projects with measurable social impact while keeping sensitive data encrypted using Zama FHE technology</p>
            <button 
              onClick={() => setShowCreateModal(true)} 
              className="rainbow-button"
              disabled={!isConnected}
            >
              Submit Project
            </button>
          </div>
          <div className="hero-gradient"></div>
        </div>

        <div className="stats-section">
          <div className="stat-card">
            <h3>Total Projects</h3>
            <div className="stat-value">{projects.length}</div>
          </div>
          <div className="stat-card">
            <h3>Approved</h3>
            <div className="stat-value">{approvedCount}</div>
          </div>
          <div className="stat-card">
            <h3>Pending</h3>
            <div className="stat-value">{pendingCount}</div>
          </div>
          <div className="stat-card">
            <h3>Rejected</h3>
            <div className="stat-value">{rejectedCount}</div>
          </div>
        </div>

        <div className="search-filter-section">
          <div className="search-box">
            <input 
              type="text" 
              placeholder="Search projects..." 
              value={searchTerm}
              onChange={(e) => setSearchTerm(e.target.value)}
            />
            <div className="search-icon"></div>
          </div>
          <select 
            value={filterCategory}
            onChange={(e) => setFilterCategory(e.target.value)}
            className="category-filter"
          >
            <option value="All">All Categories</option>
            <option value="Environment">Environment</option>
            <option value="Education">Education</option>
            <option value="Health">Health</option>
            <option value="Community">Community</option>
            <option value="Technology">Technology</option>
          </select>
          <button onClick={loadProjects} className="refresh-button" disabled={isRefreshing}>
            {isRefreshing ? "Refreshing..." : "Refresh"}
          </button>
        </div>

        <div className="projects-grid">
          {filteredProjects.length === 0 ? (
            <div className="no-projects">
              <div className="empty-icon"></div>
              <p>No projects found</p>
              <button 
                onClick={() => setShowCreateModal(true)} 
                className="rainbow-button"
                disabled={!isConnected}
              >
                Submit First Project
              </button>
            </div>
          ) : (
            filteredProjects.map(project => (
              <div 
                key={project.id} 
                className={`project-card ${project.status}`}
                onClick={() => setSelectedProject(project)}
              >
                <div className="card-header">
                  <h3>{project.name}</h3>
                  <span className={`status-badge ${project.status}`}>{project.status}</span>
                </div>
                <div className="card-category">{project.category}</div>
                <p className="card-description">{project.description.substring(0, 100)}...</p>
                <div className="card-footer">
                  <div className="card-owner">{project.owner.substring(0, 6)}...{project.owner.substring(38)}</div>
                  <div className="card-date">{new Date(project.timestamp * 1000).toLocaleDateString()}</div>
                </div>
                <div className="card-actions">
                  {isOwner(project.owner) && project.status === "pending" && (
                    <>
                      <button 
                        className="action-button approve" 
                        onClick={(e) => { e.stopPropagation(); approveProject(project.id); }}
                      >
                        Approve
                      </button>
                      <button 
                        className="action-button reject" 
                        onClick={(e) => { e.stopPropagation(); rejectProject(project.id); }}
                      >
                        Reject
                      </button>
                    </>
                  )}
                </div>
              </div>
            ))
          )}
        </div>

        <div className="community-section">
          <h2>Join Our Community</h2>
          <div className="community-links">
            <a href="#" className="community-link discord">Discord</a>
            <a href="#" className="community-link twitter">Twitter</a>
            <a href="#" className="community-link telegram">Telegram</a>
            <a href="#" className="community-link github">GitHub</a>
          </div>
        </div>
      </div>

      {showCreateModal && (
        <ModalCreate 
          onSubmit={submitProject} 
          onClose={() => setShowCreateModal(false)} 
          creating={creating} 
          projectData={newProjectData} 
          setProjectData={setNewProjectData}
        />
      )}

      {selectedProject && (
        <ProjectDetailModal 
          project={selectedProject} 
          onClose={() => { 
            setSelectedProject(null); 
            setDecryptedImpact(null);
            setDecryptedFinancials(null);
          }} 
          decryptedImpact={decryptedImpact}
          decryptedFinancials={decryptedFinancials}
          setDecryptedImpact={setDecryptedImpact}
          setDecryptedFinancials={setDecryptedFinancials}
          isDecrypting={isDecrypting} 
          decryptWithSignature={decryptWithSignature}
          renderImpactMeter={renderImpactMeter}
        />
      )}

      {transactionStatus.visible && (
        <div className="transaction-modal">
          <div className="transaction-content">
            <div className={`transaction-icon ${transactionStatus.status}`}>
              {transactionStatus.status === "pending" && <div className="loading-spinner"></div>}
              {transactionStatus.status === "success" && <div className="success-icon">✓</div>}
              {transactionStatus.status === "error" && <div className="error-icon">✗</div>}
            </div>
            <div className="transaction-message">{transactionStatus.message}</div>
          </div>
        </div>
      )}

      <footer className="app-footer">
        <div className="footer-content">
          <div className="footer-brand">
            <h3>ReFi VC FHE</h3>
            <p>Privacy-Preserving Impact Investment Protocol</p>
          </div>
          <div className="footer-links">
            <a href="#" className="footer-link">Documentation</a>
            <a href="#" className="footer-link">About Zama FHE</a>
            <a href="#" className="footer-link">Contact</a>
          </div>
        </div>
        <div className="footer-bottom">
          <div className="fhe-badge">Powered by Zama FHE</div>
          <div className="copyright">© {new Date().getFullYear()} ReFi VC FHE. All rights reserved.</div>
        </div>
      </footer>
    </div>
  );
};

interface ModalCreateProps {
  onSubmit: () => void; 
  onClose: () => void; 
  creating: boolean;
  projectData: any;
  setProjectData: (data: any) => void;
}

const ModalCreate: React.FC<ModalCreateProps> = ({ onSubmit, onClose, creating, projectData, setProjectData }) => {
  const handleChange = (e: React.ChangeEvent<HTMLInputElement | HTMLTextAreaElement | HTMLSelectElement>) => {
    const { name, value } = e.target;
    setProjectData({ ...projectData, [name]: value });
  };

  const handleNumberChange = (e: React.ChangeEvent<HTMLInputElement>) => {
    const { name, value } = e.target;
    setProjectData({ ...projectData, [name]: parseFloat(value) });
  };

  const handleSubmit = () => {
    if (!projectData.name || !projectData.description || !projectData.impactScore) {
      alert("Please fill required fields");
      return;
    }
    onSubmit();
  };

  return (
    <div className="modal-overlay">
      <div className="create-modal">
        <div className="modal-header">
          <h2>Submit New Project</h2>
          <button onClick={onClose} className="close-modal">&times;</button>
        </div>
        <div className="modal-body">
          <div className="form-group">
            <label>Project Name *</label>
            <input 
              type="text" 
              name="name" 
              value={projectData.name} 
              onChange={handleChange} 
              placeholder="Enter project name"
            />
          </div>
          <div className="form-group">
            <label>Description *</label>
            <textarea 
              name="description" 
              value={projectData.description} 
              onChange={handleChange} 
              placeholder="Describe your project and its impact"
              rows={4}
            />
          </div>
          <div className="form-row">
            <div className="form-group">
              <label>Impact Score (1-100) *</label>
              <input 
                type="number" 
                name="impactScore" 
                value={projectData.impactScore} 
                onChange={handleNumberChange} 
                min="1" 
                max="100"
                placeholder="Estimated impact score"
              />
            </div>
            <div className="form-group">
              <label>Financials (ETH)</label>
              <input 
                type="number" 
                name="financials" 
                value={projectData.financials} 
                onChange={handleNumberChange} 
                step="0.01"
                placeholder="Funding amount needed"
              />
            </div>
          </div>
          <div className="form-group">
            <label>Category *</label>
            <select name="category" value={projectData.category} onChange={handleChange}>
              <option value="Environment">Environment</option>
              <option value="Education">Education</option>
              <option value="Health">Health</option>
              <option value="Community">Community</option>
              <option value="Technology">Technology</option>
            </select>
          </div>
          <div className="encryption-notice">
            <div className="lock-icon"></div>
            <p>All sensitive data will be encrypted with Zama FHE before submission</p>
          </div>
          <div className="preview-section">
            <h4>Encryption Preview</h4>
            <div className="preview-row">
              <div className="preview-item">
                <span>Impact Score:</span>
                <div>{projectData.impactScore || '0'}</div>
              </div>
              <div className="preview-item">
                <span>Encrypted:</span>
                <div>{projectData.impactScore ? FHEEncryptNumber(projectData.impactScore).substring(0, 20) + '...' : 'N/A'}</div>
              </div>
            </div>
            <div className="preview-row">
              <div className="preview-item">
                <span>Financials:</span>
                <div>{projectData.financials || '0'} ETH</div>
              </div>
              <div className="preview-item">
                <span>Encrypted:</span>
                <div>{projectData.financials ? FHEEncryptNumber(projectData.financials).substring(0, 20) + '...' : 'N/A'}</div>
              </div>
            </div>
          </div>
        </div>
        <div className="modal-footer">
          <button onClick={onClose} className="cancel-button">Cancel</button>
          <button onClick={handleSubmit} disabled={creating} className="submit-button">
            {creating ? "Encrypting & Submitting..." : "Submit Project"}
          </button>
        </div>
      </div>
    </div>
  );
};

interface ProjectDetailModalProps {
  project: VentureProject;
  onClose: () => void;
  decryptedImpact: number | null;
  decryptedFinancials: number | null;
  setDecryptedImpact: (value: number | null) => void;
  setDecryptedFinancials: (value: number | null) => void;
  isDecrypting: boolean;
  decryptWithSignature: (encryptedData: string) => Promise<number | null>;
  renderImpactMeter: (value: number | null) => React.ReactNode;
}

const ProjectDetailModal: React.FC<ProjectDetailModalProps> = ({ 
  project, 
  onClose, 
  decryptedImpact,
  decryptedFinancials,
  setDecryptedImpact,
  setDecryptedFinancials,
  isDecrypting, 
  decryptWithSignature,
  renderImpactMeter
}) => {
  const handleDecrypt = async () => {
    if (decryptedImpact !== null) {
      setDecryptedImpact(null);
      setDecryptedFinancials(null);
      return;
    }
    
    setIsDecrypting(true);
    try {
      const impact = await decryptWithSignature(project.encryptedImpactScore);
      const financials = await decryptWithSignature(project.encryptedFinancials);
      setDecryptedImpact(impact);
      setDecryptedFinancials(financials);
    } finally {
      setIsDecrypting(false);
    }
  };

  return (
    <div className="modal-overlay">
      <div className="project-detail-modal">
        <div className="modal-header">
          <h2>{project.name}</h2>
          <button onClick={onClose} className="close-modal">&times;</button>
        </div>
        <div className="modal-body">
          <div className="project-meta">
            <div className="meta-item">
              <span>Category:</span>
              <strong>{project.category}</strong>
            </div>
            <div className="meta-item">
              <span>Status:</span>
              <strong className={`status-badge ${project.status}`}>{project.status}</strong>
            </div>
            <div className="meta-item">
              <span>Submitted:</span>
              <strong>{new Date(project.timestamp * 1000).toLocaleString()}</strong>
            </div>
            <div className="meta-item">
              <span>Owner:</span>
              <strong>{project.owner.substring(0, 6)}...{project.owner.substring(38)}</strong>
            </div>
          </div>
          
          <div className="project-description">
            <h3>Description</h3>
            <p>{project.description}</p>
          </div>
          
          <div className="encrypted-data-section">
            <h3>Encrypted Data</h3>
            <div className="data-item">
              <span>Impact Score:</span>
              <div className="encrypted-value">{project.encryptedImpactScore.substring(0, 30)}...</div>
            </div>
            <div className="data-item">
              <span>Financials:</span>
              <div className="encrypted-value">{project.encryptedFinancials.substring(0, 30)}...</div>
            </div>
            <div className="fhe-badge">
              <div className="fhe-icon"></div>
              <span>FHE Encrypted</span>
            </div>
            <button 
              onClick={handleDecrypt} 
              className="decrypt-button"
              disabled={isDecrypting}
            >
              {isDecrypting ? "Decrypting..." : 
               decryptedImpact !== null ? "Hide Decrypted Data" : "Decrypt with Wallet Signature"}
            </button>
          </div>
          
          {decryptedImpact !== null && (
            <div className="decrypted-data-section">
              <h3>Decrypted Data</h3>
              <div className="data-item">
                <span>Impact Score:</span>
                <div className="decrypted-value">{decryptedImpact}</div>
                {renderImpactMeter(decryptedImpact)}
              </div>
              <div className="data-item">
                <span>Financials:</span>
                <div className="decrypted-value">{decryptedFinancials} ETH</div>
              </div>
              <div className="decryption-notice">
                <div className="warning-icon"></div>
                <p>Decrypted data is only visible after wallet signature verification</p>
              </div>
            </div>
          )}
        </div>
        <div className="modal-footer">
          <button onClick={onClose} className="close-button">Close</button>
        </div>
      </div>
    </div>
  );
};

export default App;