import React, { useState, useMemo, useRef, useEffect } from 'react';
import VisualWorkspace from './components/VisualWorkspace.jsx';
import { checkBackendHealth } from './services/api.js';
import {
  detectEmail,
  detectPhone,
  isValidCardNumber,
  detectAadhaar
} from './detection.js';
import {
  ShieldCheck,
  Lock,
  Upload,
  Eye,
  EyeOff,
  AlertTriangle,
  ChevronRight,
  ChevronDown,
  FileText,
  CheckCircle,
  Info,
  Layers,
  Settings,
  Cpu,
  Copy,
  Check,
  RefreshCw,
  Sliders,
  ShieldAlert,
  Download
} from './Icons.jsx';

const DEFAULT_SAMPLE_TEXT = `CONFIDENTIAL VERIFICATION PAYLOAD #8849-AF
Date: 2026-11-02
Organization: FinTech Global Inc.
Auditor: Local On-Device Enclave

USER PROFILE:
- Full Name: Alex Mercer
- Primary Email: alex.mercer@cybersecurity-labs.io
- Backup Contact: dev-ops-alert@finance-corp.net
- Direct Phone: +91 98765 43210
- Secondary Phone: 09845123456
- Resident ID / Aadhaar: 4589 1234 8901

FINANCIAL CREDENTIALS:
- Corporate Card: 4532 8901 2345 8921
- Secondary Billing: 5412-7534-9012-3456

API SECRETS & TOKENS:
- Stripe Live Secret: ${'sk_' + 'live_99481029481928490128491823'}
- Google Cloud API Key: AIzaSyA391_xK902LmOpQrStUvWxYz123456
- Production Bearer Token: bearer eyJhbGciOiJIUzI1NiIsInR5cCI6IkpXVCJ9.s819204

System Notes:
All scanning executes within local WASM / WebWorker sandbox memory. Zero bytes transmitted to third-party endpoints.`;



export default function App() {
  const [activeTab, setActiveTab] = useState('text'); // 'text' | 'visual' | 'settings'
  const [showRedacted, setShowRedacted] = useState(true);
  const [visualShowRedacted, setVisualShowRedacted] = useState(false);
  const [documentName, setDocumentName] = useState('confidential_payload.txt');
  const [pendingImageFile, setPendingImageFile] = useState(null);
  const [backendStatus, setBackendStatus] = useState({ connected: false, detail: 'Checking local API...' });

  useEffect(() => {
    let active = true;
    const pollHealth = async () => {
      try {
        const health = await checkBackendHealth();
        if (active) {
          setBackendStatus({
            connected: true,
            detail: `Local FastAPI Ready (${health.face_model} + ${health.ocr_engine})`,
          });
        }
      } catch {
        if (active) {
          setBackendStatus({
            connected: false,
            detail: 'Local Python Backend Offline (127.0.0.1:8000)',
          });
        }
      }
    };
    pollHealth();
    const id = setInterval(pollHealth, 15000);
    return () => {
      active = false;
      clearInterval(id);
    };
  }, []);
  const [rawText, setRawText] = useState(DEFAULT_SAMPLE_TEXT);
  const [copied, setCopied] = useState(false);
  const fileInputRef = useRef(null);

  // Tree Expansion States for Text Scanner
  const [openNodes, setOpenNodes] = useState({
    credentials: true,
    financial: true,
    personal: true,
  });

  // Active Enabled Redaction IDs
  const [disabledRedactionIds, setDisabledRedactionIds] = useState(new Set());

  // Detection Engine Rules Toggles
  const [rules, setRules] = useState({
    apiKeys: true,
    creditCards: true,
    emails: true,
    phones: true,
    aadhaar: true,
  });

  const toggleNode = (node) => {
    setOpenNodes((prev) => ({ ...prev, [node]: !prev[node] }));
  };

  // --- REGEX DETECTION ENGINE ---
  const detectedItems = useMemo(() => {
    const items = {
      credentials: [],
      financial: [],
      personal: {
        emails: [],
        phones: [],
        aadhaar: [],
      },
    };

    if (!rawText) return items;

    // 1. API Keys & Secrets
    if (rules.apiKeys) {
      const stripeKeys = rawText.match(/\bsk_(?:live|test)_[a-zA-Z0-9]{20,}\b/g) || [];
      stripeKeys.forEach((key) => {
        items.credentials.push({
          id: `key-stripe-${key}`,
          title: 'Stripe API Secret',
          match: key,
          placeholder: '[REDACTED_STRIPE_KEY]',
          risk: 'Critical Risk',
          confidence: '99.8%',
        });
      });

      const gcpKeys = rawText.match(/\bAIzaSy[a-zA-Z0-9_-]{30,}\b/g) || [];
      gcpKeys.forEach((key) => {
        items.credentials.push({
          id: `key-gcp-${key}`,
          title: 'Google Cloud API Key',
          match: key,
          placeholder: '[REDACTED_GCP_KEY]',
          risk: 'Critical Risk',
          confidence: '99.2%',
        });
      });

      const bearerTokens = rawText.match(/\bbearer\s+[a-zA-Z0-9._-]{20,}\b/gi) || [];
      bearerTokens.forEach((token) => {
        items.credentials.push({
          id: `key-bearer-${token}`,
          title: 'Bearer Authorization Token',
          match: token,
          placeholder: '[REDACTED_BEARER_TOKEN]',
          risk: 'High Risk',
          confidence: '98.5%',
        });
      });


      const githubTokens =
        rawText.match(/\b(?:gh[pousr]_[A-Za-z0-9]{20,}|github_pat_[A-Za-z0-9_]{20,})\b/g) || [];

      githubTokens.forEach((token) => {
        items.credentials.push({
          id: `key-github-${token}`,
          title: 'GitHub Personal Access Token',
          match: token,
          placeholder: '[REDACTED_GITHUB_TOKEN]',
          risk: 'Critical Risk',
          confidence: 'Pattern Match - Review Required',
        });
      });

    }

    // 2. Financial (Credit Cards)s
    if (rules.creditCards) {
      const cardPattern = /\b(?:\d{4}[ -]?){3}\d{4}\b/g;

      const cardMatches = [];

      for (const match of rawText.matchAll(cardPattern)) {
        const card = match[0];

        if (!isValidCardNumber(card)) continue;

        const precedingText = rawText.slice(
          Math.max(0, match.index - 40),
          match.index
        );

        const isReferenceContext =
          /\b(order\s*(?:id|number|reference)|customer\s*id|employee\s*id|transaction\s*id|reference\s*number)\s*[:#-]?\s*$/i.test(precedingText);

        if (!isReferenceContext) {
          cardMatches.push(card);
        }
      }



      cardMatches.forEach((card) => {
        const alreadyDetected = items.financial.some(
          (item) => item.match === card
        );

        if (alreadyDetected) return;

        const occurrenceCount = rawText.split(card).length - 1;

        items.financial.push({
          id: `card-${card}`,
          title: 'Payment Card Number',
          match: card,
          placeholder: '[REDACTED_CARD_NUMBER]',
          risk: 'High Risk',
          confidence: '97.4%',
          occurrences: occurrenceCount,
        });
      });
    }

    // 3. Personal - Emails
    if (rules.emails) {
      const emailMatches = detectEmail(rawText);


      //emailMatches.forEach((email) => {
      /*items.personal.emails.push({
        id: `email-${email}`,
        title: 'Email Address',
        match: email,
        placeholder: '[REDACTED_EMAIL]',
        risk: 'Medium Risk',
        confidence: '99.5%',*/

      emailMatches.forEach((email) => {
        const alreadyDetected = items.personal.emails.some(
          (item) => item.match === email
        );

        if (alreadyDetected) return;
        const occurrenceCount = rawText.split(email).length - 1;

        console.log("Email:", email);
        console.log("Occurrences:", occurrenceCount);
        items.personal.emails.push({
          id: `email-${email}`,
          title: 'Email Address',
          match: email,
          placeholder: '[REDACTED_EMAIL]',
          risk: 'Medium Risk',
          confidence: '99.5%',
          occurrences: occurrenceCount,
        });
      });
    }

    // 4. Personal - Aadhaar-like 12-digit IDs
    if (rules.aadhaar) {
      const aadhaarMatches = detectAadhaar(rawText);

      aadhaarMatches.forEach((idNum) => {
        const alreadyDetected = items.personal.aadhaar.some(
          (item) => item.match === idNum
        );

        if (alreadyDetected) return;

        const occurrenceCount = aadhaarMatches.filter(
          (match) => match.replace(/\D/g, "") === idNum.replace(/\D/g, "")
        ).length;

        items.personal.aadhaar.push({
          id: `aadhaar-${idNum}`,
          title: 'National Identity / Aadhaar Number',
          match: idNum,
          placeholder: '[REDACTED_NATIONAL_ID]',
          risk: 'High Risk',
          confidence: '95.0%',
          occurrences: occurrenceCount,
        });
      });
    }

    // 5. Personal - Phone Numbers
    if (rules.phones) {
      const phoneMatches = detectPhone(rawText);

      phoneMatches.forEach((phone) => {
        const alreadyDetected = items.personal.phones.some(
          (item) => item.match === phone
        );
        if (alreadyDetected) return;
        const escapedPhone = phone.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");

        const phonePatternForCount =
          /(?<!\d)(?:\+91[\s-]?|91[\s-]?|0)?[6-9]\d{9}(?!\d)/g;
        const occurrenceCount = [...rawText.matchAll(phonePatternForCount)]
          .filter((match) => match[0] === phone)
          .length;

        items.personal.phones.push({
          id: `phone-${phone}`,
          title: 'Direct Phone Number',
          match: phone,
          placeholder: '[REDACTED_PHONE_NUMBER]',
          risk: 'Medium Risk',
          confidence: '94.2%',
          occurrences: occurrenceCount,
        });
      });
    }

    return items;
  }, [rawText, rules]);

  // Total detected items count
  const totalDetections =
    detectedItems.credentials.length +
    detectedItems.financial.length +
    detectedItems.personal.emails.length +
    detectedItems.personal.aadhaar.length +
    detectedItems.personal.phones.length;

  // Generate Redacted Text Output
  const redactedText = useMemo(() => {
    let result = rawText;
    const allItems = [
      ...detectedItems.credentials,
      ...detectedItems.financial,
      ...detectedItems.personal.emails,
      ...detectedItems.personal.aadhaar,
      ...detectedItems.personal.phones,
    ];

    allItems.forEach((item) => {
      if (!disabledRedactionIds.has(item.id)) {
        result = result.replaceAll(item.match, item.placeholder);
      }
    });

    return result;
  }, [rawText, detectedItems, disabledRedactionIds]);

  // Download Redacted Text
  const handleDownloadText = () => {
    const blob = new Blob([redactedText], {
      type: 'text/plain;charset=utf-8',
    });

    const url = URL.createObjectURL(blob);

    const link = document.createElement('a');
    link.href = url;
    link.download = 'PIIGuard-Redacted-Output.txt';

    document.body.appendChild(link);
    link.click();

    document.body.removeChild(link);
    URL.revokeObjectURL(url);
  };

  const toggleRedactionItem = (id) => {
    setDisabledRedactionIds((prev) => {
      const next = new Set(prev);
      if (next.has(id)) {
        next.delete(id);
      } else {
        next.add(id);
      }
      return next;
    });
  };

  const handleCopyText = () => {
    const textToCopy = showRedacted ? redactedText : rawText;
    navigator.clipboard.writeText(textToCopy);
    setCopied(true);
    setTimeout(() => setCopied(false), 2000);
  };

  const handleFileUpload = (e) => {
    const file = e.target.files?.[0];
    if (!file) return;
    e.target.value = '';

    setDocumentName(file.name);
    const isImage =
      file.type.startsWith('image/') ||
      /\.(png|jpe?g|webp|bmp)$/i.test(file.name);

    if (isImage) {
      setPendingImageFile(file);
      setActiveTab('visual');
    } else {
      const reader = new FileReader();
      reader.onload = (event) => {
        if (event.target?.result) {
          setRawText(event.target.result);
          setActiveTab('text');
        }
      };
      reader.readAsText(file);
    }
  };

  return (
    <div
      style={{
        position: 'fixed',
        top: 0,
        left: 0,
        width: '100vw',
        height: '100vh',
        zIndex: 9999,
        backgroundColor: '#05070B',
      }}
      className="flex bg-[#05070B] text-slate-100 overflow-hidden select-none font-sans"
    >
      {/* Background Ambient Glows */}
      <div className="absolute top-[-10%] left-[-10%] w-[45%] h-[45%] bg-teal-500/10 rounded-full blur-[140px] pointer-events-none" />
      <div className="absolute bottom-[-10%] right-[-10%] w-[45%] h-[45%] bg-purple-600/10 rounded-full blur-[140px] pointer-events-none" />

      {/* Hidden File Input */}
      <input
        type="file"
        ref={fileInputRef}
        onChange={handleFileUpload}
        className="hidden"
        accept=".txt,.json,.csv,.log,.png,.jpg,.jpeg,.webp,.bmp"
      />

      {/* Sidebar Navigation */}
      <aside className="w-16 flex-shrink-0 flex flex-col items-center py-6 border-r border-slate-800/60 bg-[#0A0D14]/70 backdrop-blur-xl z-20">
        <div
          onClick={() => setActiveTab('text')}
          className="w-10 h-10 rounded-xl bg-gradient-to-tr from-teal-500 to-cyan-400 flex items-center justify-center shadow-lg shadow-teal-500/20 mb-8 cursor-pointer hover:scale-105 transition"
          title="PIIGuard Home"
        >
          <Lock className="w-5 h-5 text-slate-950 stroke-[2.5]" />
        </div>

        <nav className="flex flex-col gap-5">
          <button
            onClick={() => setActiveTab('text')}
            className={`p-2.5 rounded-xl transition ${activeTab === 'text'
              ? 'bg-slate-800 text-teal-400 border border-teal-500/40 shadow-lg shadow-teal-500/10'
              : 'text-slate-400 hover:text-slate-200 hover:bg-slate-800/40'
              }`}
            title="Document & PII Text Scanner"
          >
            <Layers className="w-5 h-5" />
          </button>
          <button
            onClick={() => setActiveTab('visual')}
            className={`p-2.5 rounded-xl transition ${activeTab === 'visual'
              ? 'bg-slate-800 text-teal-400 border border-teal-500/40 shadow-lg shadow-teal-500/10'
              : 'text-slate-400 hover:text-slate-200 hover:bg-slate-800/40'
              }`}
            title="Tactical Visual Canvas HUD"
          >
            <Cpu className="w-5 h-5" />
          </button>
          <button
            onClick={() => setActiveTab('settings')}
            className={`p-2.5 rounded-xl transition ${activeTab === 'settings'
              ? 'bg-slate-800 text-teal-400 border border-teal-500/40 shadow-lg shadow-teal-500/10'
              : 'text-slate-400 hover:text-slate-200 hover:bg-slate-800/40'
              }`}
            title="Rules & Engine Configuration"
          >
            <Settings className="w-5 h-5" />
          </button>
        </nav>

        <div className="mt-auto flex flex-col items-center gap-3">
          <div
            className="w-2.5 h-2.5 rounded-full bg-teal-400 animate-pulse"
            title="Local Sandbox Engine Connected"
          />
        </div>
      </aside>

      {/* Main Body Container */}
      <div className="flex-1 flex flex-col min-w-0 h-full overflow-hidden z-10">
        {/* Header Bar */}
        <header className="h-16 flex-shrink-0 border-b border-slate-800/60 bg-[#0A0D14]/50 backdrop-blur-md px-6 flex items-center justify-between">
          <div className="flex items-center gap-3">
            <h1 className="font-bold text-lg tracking-wide text-slate-100 flex items-center gap-2">
              <ShieldCheck className="w-5 h-5 text-teal-400" />
              <span>PIIGuard</span>
              <span className="text-[10px] font-mono px-2 py-0.5 rounded bg-teal-500/10 text-teal-300 border border-teal-500/30">
                LOCAL PRIVACY HUD
              </span>
            </h1>
            <span
              title={backendStatus.detail}
              className={`text-xs font-mono px-2.5 py-0.5 rounded-full border flex items-center gap-1.5 hidden sm:flex ${
                backendStatus.connected
                  ? 'bg-teal-500/10 text-teal-400 border-teal-500/20'
                  : 'bg-amber-500/10 text-amber-300 border-amber-500/20'
              }`}
            >
              <span
                className={`w-1.5 h-1.5 rounded-full ${
                  backendStatus.connected ? 'bg-teal-400 animate-pulse' : 'bg-amber-400'
                }`}
              />
              {backendStatus.connected ? 'LOCAL CV/OCR ENGINE ACTIVE' : 'CLIENT TEXT ENGINE (BACKEND OFFLINE)'}
            </span>
          </div>

          <div className="flex items-center gap-3">
            {/* Redacted View / Original View Toggle */}
            {activeTab === 'text' && (
              <button
                onClick={() => setShowRedacted(!showRedacted)}
                className="flex items-center gap-2 px-3 py-1.5 rounded-lg bg-slate-900 border border-slate-800 text-xs font-medium hover:border-slate-700 transition"
              >
                {showRedacted ? (
                  <EyeOff className="w-3.5 h-3.5 text-teal-400" />
                ) : (
                  <Eye className="w-3.5 h-3.5 text-slate-400" />
                )}
                <span>{showRedacted ? 'Redacted View' : 'Original View'}</span>
              </button>
            )}

            {/* Copy Button */}
            {activeTab === 'text' && (
              <button
                onClick={handleCopyText}
                className="flex items-center gap-1.5 px-3 py-1.5 rounded-lg bg-slate-900 border border-slate-800 text-xs font-medium hover:border-slate-700 text-slate-200 transition"
              >
                {copied ? (
                  <>
                    <Check className="w-3.5 h-3.5 text-teal-400" />
                    <span className="text-teal-400">Copied!</span>
                  </>
                ) : (
                  <>
                    <Copy className="w-3.5 h-3.5 text-slate-400" />
                    <span>Copy Output</span>
                  </>
                )}
              </button>
            )}

            {/* Download Redacted Output Button */}
            {activeTab === 'text' && (
              <button
                onClick={handleDownloadText}
                className="flex items-center gap-1.5 px-3 py-1.5 rounded-lg bg-slate-900 border border-slate-800 text-xs font-medium hover:border-teal-500 text-slate-200 transition"
              >
                <Download className="w-3.5 h-3.5 text-teal-400" />
                <span>Download Output</span>
              </button>
            )}

            {/* Import File Button */}
            <button
              onClick={() => fileInputRef.current?.click()}
              className="flex items-center gap-2 px-3.5 py-1.5 rounded-lg bg-teal-500 hover:bg-teal-400 text-slate-950 font-bold text-xs transition shadow-lg shadow-teal-500/20"
            >
              <Upload className="w-3.5 h-3.5 stroke-[2.5]" />
              <span>Import File</span>
            </button>
          </div>
        </header>

        {/* Tab 1: DOCUMENT & TEXT SCANNER */}
        {activeTab === 'text' && (
          <div className="flex-1 flex overflow-hidden p-6 gap-6 min-h-0">
            {/* Left Panel: Text Scanner & Document Editor */}
            <main className="flex-1 bg-[#0A0D14]/40 backdrop-blur-xl border border-slate-800/60 rounded-2xl p-6 flex flex-col min-w-0 relative overflow-hidden">
              <div className="flex items-center justify-between pb-3 border-b border-slate-800/40 flex-shrink-0">
                <div className="flex items-center gap-2 text-xs text-slate-400 font-mono">
                  <FileText className="w-4 h-4 text-teal-400" />
                  <span className="font-semibold text-slate-200">{documentName}</span>
                </div>
                <div className="flex items-center gap-3">
                  <button
                    onClick={() => setRawText(DEFAULT_SAMPLE_TEXT)}
                    className="text-[11px] font-mono text-slate-400 hover:text-teal-400 flex items-center gap-1 transition"
                    title="Reset to sample confidential document"
                  >
                    <RefreshCw className="w-3 h-3" />
                    <span>Reset Sample</span>
                  </button>
                  <span className="text-xs bg-slate-800/80 border border-slate-700/60 text-slate-300 px-2 py-0.5 rounded font-mono">
                    {totalDetections} Sensitive Matches
                  </span>
                </div>
              </div>

              {/* Text Input / Redacted Output Area */}
              <div className="flex-1 mt-4 flex flex-col min-h-0">
                {showRedacted ? (
                  <div className="flex-1 rounded-xl bg-slate-950/70 border border-slate-800/60 p-5 overflow-y-auto font-mono text-xs leading-relaxed text-slate-300 whitespace-pre-wrap select-text">
                    {redactedText}
                  </div>
                ) : (
                  <textarea
                    value={rawText}
                    onChange={(e) => setRawText(e.target.value)}
                    placeholder="Paste or type text here to scan for sensitive information in real time..."
                    className="flex-1 rounded-xl bg-slate-950/70 border border-slate-800/60 p-5 font-mono text-xs leading-relaxed text-slate-200 placeholder-slate-600 outline-none focus:border-teal-500/50 resize-none"
                  />
                )}
                <div className="mt-2 flex items-center justify-between text-[11px] font-mono text-slate-500">
                  <span>
                    {showRedacted
                      ? 'Showing sanitized preview. Switch to Original View to edit text.'
                      : 'Live editing enabled. Type or paste sensitive content freely.'}
                  </span>
                  <span>{rawText.length} characters</span>
                </div>
              </div>
            </main>

            {/* Right Panel: Detection Hierarchy Tree */}
            <aside className="w-96 flex-shrink-0 bg-[#0A0D14]/40 backdrop-blur-xl border border-slate-800/60 rounded-2xl p-5 flex flex-col gap-4 overflow-hidden">
              <div className="flex items-center justify-between pb-3 border-b border-slate-800/40 flex-shrink-0">
                <h3 className="font-semibold text-sm text-slate-200 flex items-center gap-2">
                  <AlertTriangle className="w-4 h-4 text-amber-400" />
                  <span>Detection Hierarchy</span>
                </h3>
                <span className="text-xs bg-slate-800 text-teal-400 px-2 py-0.5 rounded-full font-mono">
                  {totalDetections} Total
                </span>
              </div>

              {/* Tree Container */}
              <div className="flex-1 overflow-y-auto space-y-3 text-xs font-mono pr-1">
                {/* Level 1: Credentials */}
                <div className="border border-slate-800/60 rounded-xl bg-slate-900/40 overflow-hidden">
                  <div
                    onClick={() => toggleNode('credentials')}
                    className="flex items-center justify-between p-3 cursor-pointer hover:bg-slate-800/40 transition"
                  >
                    <div className="flex items-center gap-2">
                      {openNodes.credentials ? (
                        <ChevronDown className="w-4 h-4 text-slate-400" />
                      ) : (
                        <ChevronRight className="w-4 h-4 text-slate-400" />
                      )}
                      <span className="font-semibold text-amber-400">1. Credentials & Secrets</span>
                    </div>
                    <span className="px-1.5 py-0.5 rounded bg-amber-500/10 text-amber-400 text-[10px] font-semibold">
                      {detectedItems.credentials.length} Items
                    </span>
                  </div>

                  {openNodes.credentials && (
                    <div className="pl-6 pr-3 pb-3 space-y-2 border-t border-slate-800/40 pt-2">
                      {detectedItems.credentials.length === 0 ? (
                        <div className="text-slate-500 text-[11px] py-1">No API secrets detected</div>
                      ) : (
                        detectedItems.credentials.map((item) => (
                          <div
                            key={item.id}
                            className="p-2.5 rounded-lg bg-slate-950/70 border border-slate-800/40 flex items-center justify-between gap-2"
                          >
                            <div className="min-w-0">
                              <div className="text-slate-200 font-semibold truncate">{item.title}</div>
                              <div className="text-[10px] text-slate-500 truncate font-mono">{item.match}</div>
                            </div>
                            <button
                              onClick={() => toggleRedactionItem(item.id)}
                              className={`p-1 rounded transition ${disabledRedactionIds.has(item.id)
                                ? 'text-slate-600 hover:text-slate-400'
                                : 'text-teal-400 hover:text-teal-300'
                                }`}
                              title={
                                disabledRedactionIds.has(item.id)
                                  ? 'Click to enable redaction'
                                  : 'Click to disable redaction'
                              }
                            >
                              <CheckCircle className="w-4 h-4" />
                            </button>
                          </div>
                        ))
                      )}
                    </div>
                  )}
                </div>

                {/* Level 1: Financial */}
                <div className="border border-slate-800/60 rounded-xl bg-slate-900/40 overflow-hidden">
                  <div
                    onClick={() => toggleNode('financial')}
                    className="flex items-center justify-between p-3 cursor-pointer hover:bg-slate-800/40 transition"
                  >
                    <div className="flex items-center gap-2">
                      {openNodes.financial ? (
                        <ChevronDown className="w-4 h-4 text-slate-400" />
                      ) : (
                        <ChevronRight className="w-4 h-4 text-slate-400" />
                      )}
                      <span className="font-semibold text-teal-400">2. Financial Data</span>
                    </div>
                    <span className="px-1.5 py-0.5 rounded bg-teal-500/10 text-teal-400 text-[10px] font-semibold">
                      {detectedItems.financial.length} Items
                    </span>
                  </div>

                  {openNodes.financial && (
                    <div className="pl-6 pr-3 pb-3 space-y-2 border-t border-slate-800/40 pt-2">
                      {detectedItems.financial.length === 0 ? (
                        <div className="text-slate-500 text-[11px] py-1">No payment cards detected</div>
                      ) : (
                        detectedItems.financial.map((item) => (
                          <div
                            key={item.id}
                            className="p-2.5 rounded-lg bg-slate-950/70 border border-slate-800/40 flex items-center justify-between gap-2"
                          >
                            <div className="min-w-0">
                              <div className="text-slate-200 font-semibold truncate">{item.title}</div>
                              <div className="text-[10px] text-slate-500 truncate font-mono">{item.match}</div>
                              {item.occurrences && (
                                <div className="text-[10px] text-teal-400 mt-1">
                                  {item.occurrences} occurrences
                                </div>
                              )}

                            </div>
                            <button
                              onClick={() => toggleRedactionItem(item.id)}
                              className={`p-1 rounded transition ${disabledRedactionIds.has(item.id)
                                ? 'text-slate-600 hover:text-slate-400'
                                : 'text-teal-400 hover:text-teal-300'
                                }`}
                              title={
                                disabledRedactionIds.has(item.id)
                                  ? 'Click to enable redaction'
                                  : 'Click to disable redaction'
                              }
                            >
                              <CheckCircle className="w-4 h-4" />
                            </button>
                          </div>
                        ))
                      )}
                    </div>
                  )}
                </div>

                {/* Level 1: Personal Identifiers */}
                <div className="border border-slate-800/60 rounded-xl bg-slate-900/40 overflow-hidden">
                  <div
                    onClick={() => toggleNode('personal')}
                    className="flex items-center justify-between p-3 cursor-pointer hover:bg-slate-800/40 transition"
                  >
                    <div className="flex items-center gap-2">
                      {openNodes.personal ? (
                        <ChevronDown className="w-4 h-4 text-slate-400" />
                      ) : (
                        <ChevronRight className="w-4 h-4 text-slate-400" />
                      )}
                      <span className="font-semibold text-cyan-400">3. Personal & Contact Info</span>
                    </div>
                    <span className="px-1.5 py-0.5 rounded bg-cyan-500/10 text-cyan-400 text-[10px] font-semibold">
                      {detectedItems.personal.emails.length +
                        detectedItems.personal.phones.length +
                        detectedItems.personal.aadhaar.length}{' '}
                      Items
                    </span>
                  </div>

                  {openNodes.personal && (
                    <div className="pl-6 pr-3 pb-3 space-y-2 border-t border-slate-800/40 pt-2">
                      {[
                        ...detectedItems.personal.emails,
                        ...detectedItems.personal.phones,
                        ...detectedItems.personal.aadhaar,
                      ].map((item) => (
                        <div
                          key={item.id}
                          className="p-2.5 rounded-lg bg-slate-950/70 border border-slate-800/40 flex items-center justify-between gap-2"
                        >
                          <div className="min-w-0">
                            <div className="text-slate-200 font-semibold truncate">{item.title}</div>
                            <div className="text-[10px] text-slate-500 truncate font-mono">{item.match}</div>
                            {item.occurrences && (
                              <div className="text-[10px] text-teal-400 mt-1">
                                {item.occurrences} occurrences
                              </div>
                            )}
                          </div>
                          <button
                            onClick={() => toggleRedactionItem(item.id)}
                            className={`p-1 rounded transition ${disabledRedactionIds.has(item.id)
                              ? 'text-slate-600 hover:text-slate-400'
                              : 'text-teal-400 hover:text-teal-300'
                              }`}
                          >
                            <CheckCircle className="w-4 h-4" />
                          </button>
                        </div>
                      ))}
                    </div>
                  )}
                </div>
              </div>

              {/* Zero-Knowledge Security Badge */}
              <div className="p-3 rounded-xl bg-teal-500/5 border border-teal-500/20 flex items-center gap-3 flex-shrink-0">
                <Info className="w-5 h-5 text-teal-400 shrink-0" />
                <p className="text-[11px] text-slate-400 leading-normal">
                  Redaction rules executed via WASM/ONNX models locally. 0 bytes leave your machine.
                </p>
              </div>
            </aside>
          </div>
        )}

        {/* Tab 2: TACTICAL VISUAL HUD (IMAGE & BOUNDING BOX WORKSPACE) */}
        {activeTab === 'visual' && (
          <VisualWorkspace
            pendingFile={pendingImageFile}
            onPendingFileConsumed={() => setPendingImageFile(null)}
            rules={rules}
            showRedacted={visualShowRedacted}
            onSetShowRedacted={setVisualShowRedacted}
            onTriggerUpload={() => fileInputRef.current?.click()}
            onDocumentNameChange={setDocumentName}
          />
        )}

        {/* Tab 3: SETTINGS & PRIVACY ENGINE */}
        {
          activeTab === 'settings' && (
            <div className="flex-1 overflow-y-auto p-8 max-w-4xl mx-auto space-y-6">
              <div className="border-b border-slate-800 pb-4">
                <h2 className="text-xl font-bold text-slate-100 flex items-center gap-2">
                  <Sliders className="w-5 h-5 text-teal-400" />
                  <span>Detection Engine & Enclave Rules</span>
                </h2>
                <p className="text-xs text-slate-400 mt-1">
                  Customize which patterns PIIGuard identifies and redacts before data leaves your browser memory.
                </p>
              </div>

              <div className="grid grid-cols-1 md:grid-cols-2 gap-4">
                {[
                  {
                    id: 'apiKeys',
                    title: 'API Keys & Secrets',
                    desc: 'Detects Stripe secret keys, GCP API keys, Bearer tokens, GitHub tokens',
                    risk: 'Critical',
                  },
                  {
                    id: 'creditCards',
                    title: 'Credit & Payment Cards',
                    desc: 'Identifies 16-digit Visa, Mastercard, AMEX formats with Luhn check',
                    risk: 'High',
                  },
                  {
                    id: 'aadhaar',
                    title: 'Aadhaar & National IDs',
                    desc: '12-digit Indian Aadhaar patterns with spaces/hyphens',
                    risk: 'High',
                  },
                  {
                    id: 'emails',
                    title: 'Email Addresses',
                    desc: 'Standard RFC-5322 compliant email detection',
                    risk: 'Medium',
                  },
                  {
                    id: 'phones',
                    title: 'Phone Numbers',
                    desc: 'Indian mobile (+91/0) and standard international dial formats',
                    risk: 'Medium',
                  },
                ].map((rule) => (
                  <div
                    key={rule.id}
                    className="p-4 rounded-xl bg-slate-900/60 border border-slate-800 flex items-start justify-between gap-4"
                  >
                    <div>
                      <div className="flex items-center gap-2">
                        <span className="font-semibold text-sm text-slate-200">{rule.title}</span>
                        <span className="text-[10px] font-mono px-1.5 py-0.5 rounded bg-slate-800 text-slate-400 border border-slate-700">
                          {rule.risk}
                        </span>
                      </div>
                      <p className="text-xs text-slate-400 mt-1">{rule.desc}</p>
                    </div>
                    <input
                      type="checkbox"
                      checked={rules[rule.id]}
                      onChange={(e) => setRules((prev) => ({ ...prev, [rule.id]: e.target.checked }))}
                      className="w-5 h-5 accent-teal-400 rounded cursor-pointer mt-1"
                    />
                  </div>
                ))}
              </div>

              <div className="p-4 rounded-xl bg-teal-500/5 border border-teal-500/20 space-y-2">
                <div className="flex items-center gap-2 text-teal-400 font-semibold text-xs">
                  <ShieldAlert className="w-4 h-4" />
                  <span>Local-First Execution Guarantee</span>
                </div>
                <p className="text-xs text-slate-400 leading-relaxed">
                  Text scanning executes strictly in browser memory, while image Face, QR, PaddleOCR,
                  and pixel redaction execute on your local FastAPI backend bound to 127.0.0.1. Zero
                  images or secrets are transmitted to external APIs or cloud services.
                </p>
              </div>
            </div>
          )
        }
      </div>
    </div>
  );
}
