import React, { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import {
  AlertTriangle,
  Download,
  Eraser,
  Eye,
  EyeOff,
  Hand,
  Maximize2,
  MousePointer,
  Paintbrush,
  Redo2,
  RefreshCw,
  Search,
  ShieldAlert,
  Square,
  Trash2,
  Undo2,
  Upload,
  ZoomIn,
  ZoomOut,
} from '../Icons.jsx';
import {
  deleteImageSession,
  downloadSanitizedPng,
  getOriginalImageUrl,
  redactImage,
  runDetection,
  uploadImage,
} from '../services/api.js';
import {
  clientToImagePoint,
  computeFitTransform,
  normalizeRect,
  pointHitsBrushStroke,
  pointInBox,
  pointsToBoundingBox,
} from '../utils/coordinates.js';

const CATEGORY_META = {
  face: { label: 'Face', color: '#10b981', badgeClass: 'bg-emerald-500/20 text-emerald-300 border-emerald-500/40' },
  qr_code: { label: 'QR Code', color: '#a855f7', badgeClass: 'bg-purple-500/20 text-purple-300 border-purple-500/40' },
  email: { label: 'Email', color: '#06b6d4', badgeClass: 'bg-cyan-500/20 text-cyan-300 border-cyan-500/40' },
  phone: { label: 'Phone', color: '#38bdf8', badgeClass: 'bg-sky-500/20 text-sky-300 border-sky-500/40' },
  aadhaar: { label: 'Aadhaar-like', color: '#f59e0b', badgeClass: 'bg-amber-500/20 text-amber-300 border-amber-500/40' },
  credit_card: { label: 'Card-like', color: '#f97316', badgeClass: 'bg-orange-500/20 text-orange-300 border-orange-500/40' },
  api_key: { label: 'API Secret', color: '#ef4444', badgeClass: 'bg-red-500/20 text-red-300 border-red-500/40' },
  pii_other: { label: 'Custom PII', color: '#ec4899', badgeClass: 'bg-pink-500/20 text-pink-300 border-pink-500/40' },
  ocr_text: { label: 'OCR Text', color: '#94a3b8', badgeClass: 'bg-slate-500/20 text-slate-300 border-slate-500/40' },
  manual_box: { label: 'Manual Box', color: '#14b8a6', badgeClass: 'bg-teal-500/20 text-teal-300 border-teal-500/40' },
  manual_brush: { label: 'Manual Brush', color: '#14b8a6', badgeClass: 'bg-teal-500/20 text-teal-300 border-teal-500/40' },
};

const FILTER_TABS = [
  { id: 'all', label: 'All' },
  { id: 'face', label: 'Faces' },
  { id: 'qr_code', label: 'QR' },
  { id: 'email', label: 'Emails' },
  { id: 'phone', label: 'Phones' },
  { id: 'aadhaar', label: 'Aadhaar' },
  { id: 'credit_card', label: 'Cards' },
  { id: 'api_key', label: 'Secrets' },
  { id: 'manual', label: 'Manual' },
];

export default function VisualWorkspace({
  pendingFile,
  onPendingFileConsumed,
  rules,
  showRedacted,
  onSetShowRedacted,
  onTriggerUpload,
  onDocumentNameChange,
}) {
  // Backend session state
  const [imageSession, setImageSession] = useState(null); // { imageId, filename, width, height, originalUrl }
  const [enginesUsed, setEnginesUsed] = useState({});
  const [uploadLoading, setUploadLoading] = useState(false);
  const [detectLoading, setDetectLoading] = useState(false);
  const [redactLoading, setRedactLoading] = useState(false);
  const [workspaceError, setWorkspaceError] = useState(null);
  const [statusMessage, setStatusMessage] = useState('Upload an image (PNG, JPG, WEBP, BMP) to run local privacy detection.');

  // Undo / Redo history for detections + manual regions
  const [history, setHistory] = useState({ past: [], present: [], future: [] });
  const detections = history.present;

  // Tool & visual settings
  const [activeTool, setActiveTool] = useState('select'); // 'select' | 'draw' | 'brush' | 'eraser' | 'pan'
  const [redactStyle, setRedactStyle] = useState('pixelate'); // 'blur' | 'pixelate' | 'black'
  const [intensity, setIntensity] = useState(18);
  const [brushSize, setBrushSize] = useState(28);
  const [showOverlays, setShowOverlays] = useState(true);
  const [selectedDetectionId, setSelectedDetectionId] = useState(null);
  const [categoryFilter, setCategoryFilter] = useState('all');
  const [searchQuery, setSearchQuery] = useState('');

  // Sanitized backend preview
  const [sanitizedPreviewUrl, setSanitizedPreviewUrl] = useState(null);
  const [securityNote, setSecurityNote] = useState('');

  // Zoom & pan
  const [zoom, setZoom] = useState(1);
  const [fitScale, setFitScale] = useState(1);
  const [pan, setPan] = useState({ x: 0, y: 0 });
  const [spacePressed, setSpacePressed] = useState(false);

  // Interactive drawing drafts
  const [draftBox, setDraftBox] = useState(null);
  const [draftStroke, setDraftStroke] = useState(null);

  const viewportRef = useRef(null);
  const stageRef = useRef(null);
  const pointerStateRef = useRef(null);
  const fileDropInputRef = useRef(null);

  const commitDetections = useCallback((updater) => {
    setHistory((prev) => {
      const nextPresent = typeof updater === 'function' ? updater(prev.present) : updater;
      if (nextPresent === prev.present) return prev;
      return {
        past: [...prev.past.slice(-39), prev.present],
        present: nextPresent,
        future: [],
      };
    });
  }, []);

  const canUndo = history.past.length > 0;
  const canRedo = history.future.length > 0;

  const handleUndo = useCallback(() => {
    setHistory((prev) => {
      if (prev.past.length === 0) return prev;
      const previous = prev.past[prev.past.length - 1];
      return {
        past: prev.past.slice(0, -1),
        present: previous,
        future: [prev.present, ...prev.future],
      };
    });
  }, []);

  const handleRedo = useCallback(() => {
    setHistory((prev) => {
      if (prev.future.length === 0) return prev;
      const next = prev.future[0];
      return {
        past: [...prev.past, prev.present],
        present: next,
        future: prev.future.slice(1),
      };
    });
  }, []);

  const resetZoomFit = useCallback(() => {
    if (!viewportRef.current || !imageSession) return;
    const rect = viewportRef.current.getBoundingClientRect();
    const fit = computeFitTransform(rect.width, rect.height, imageSession.width, imageSession.height);
    setFitScale(fit.scale);
    setZoom(1);
    setPan({ x: fit.x, y: fit.y });
  }, [imageSession]);

  // Fit stage on image load or viewport resize
  useEffect(() => {
    if (!viewportRef.current || !imageSession) return;
    const el = viewportRef.current;
    const updateFit = () => {
      const rect = el.getBoundingClientRect();
      const fit = computeFitTransform(rect.width, rect.height, imageSession.width, imageSession.height);
      setFitScale(fit.scale);
      setPan((prev) => (zoom === 1 ? { x: fit.x, y: fit.y } : prev));
    };
    updateFit();
    const observer = new ResizeObserver(updateFit);
    observer.observe(el);
    return () => observer.disconnect();
  }, [imageSession, zoom]);

  // Handle upload + auto-detect workflow
  const processImageFile = useCallback(
    async (file) => {
      if (!file) return;
      setWorkspaceError(null);
      setUploadLoading(true);
      setSanitizedPreviewUrl(null);
      setSelectedDetectionId(null);
      setStatusMessage(`Uploading "${file.name}" to local PIIGuard backend...`);

      try {
        if (imageSession?.imageId) {
          deleteImageSession(imageSession.imageId).catch(() => {});
        }
        const uploaded = await uploadImage(file);
        const session = {
          imageId: uploaded.image_id,
          filename: uploaded.filename,
          width: uploaded.width,
          height: uploaded.height,
          originalUrl: `${getOriginalImageUrl(uploaded.image_id)}?t=${Date.now()}`,
        };
        setImageSession(session);
        onDocumentNameChange?.(uploaded.filename);
        setHistory({ past: [], present: [], future: [] });
        setZoom(1);
        onSetShowRedacted?.(false);

        setUploadLoading(false);
        setDetectLoading(true);
        setStatusMessage('Running local Face, QR, PaddleOCR, and PII detection...');

        const detectResp = await runDetection(uploaded.image_id, {
          faces: true,
          qr_codes: true,
          emails: rules?.emails ?? true,
          phones: rules?.phones ?? true,
          aadhaar: rules?.aadhaar ?? true,
          credit_cards: rules?.creditCards ?? true,
          api_keys: rules?.apiKeys ?? true,
          include_raw_ocr: false,
        });

        setHistory({ past: [], present: detectResp.detections || [], future: [] });
        setEnginesUsed(detectResp.engines_used || {});
        setStatusMessage(
          `Detected ${detectResp.detections.length} potential privacy item(s) locally (${uploaded.width}×${uploaded.height}px).`
        );
      } catch (err) {
        setWorkspaceError(err.message || 'Failed to process image on local backend.');
        setStatusMessage('Backend processing error. Ensure FastAPI is running on 127.0.0.1:8000.');
      } finally {
        setUploadLoading(false);
        setDetectLoading(false);
      }
    },
    [imageSession, onDocumentNameChange, onSetShowRedacted, rules]
  );

  // Consume file uploaded from top header button
  useEffect(() => {
    if (pendingFile) {
      processImageFile(pendingFile);
      onPendingFileConsumed?.();
    }
  }, [pendingFile, processImageFile, onPendingFileConsumed]);

  const handleRescan = useCallback(async () => {
    if (!imageSession) return;
    setWorkspaceError(null);
    setDetectLoading(true);
    setStatusMessage('Re-running local detection with current rule settings...');
    try {
      const resp = await runDetection(imageSession.imageId, {
        faces: true,
        qr_codes: true,
        emails: rules?.emails ?? true,
        phones: rules?.phones ?? true,
        aadhaar: rules?.aadhaar ?? true,
        credit_cards: rules?.creditCards ?? true,
        api_keys: rules?.apiKeys ?? true,
        include_raw_ocr: false,
      });
      const manualItems = detections.filter((d) => d.source === 'manual');
      const autoItems = (resp.detections || []).filter((d) => d.source !== 'manual');
      commitDetections([...autoItems, ...manualItems]);
      setEnginesUsed(resp.engines_used || {});
      setSanitizedPreviewUrl(null);
      setStatusMessage(`Scan complete: ${autoItems.length} automatic detection(s) found.`);
    } catch (err) {
      setWorkspaceError(err.message || 'Re-scan failed.');
    } finally {
      setDetectLoading(false);
    }
  }, [commitDetections, detections, imageSession, rules]);

  const buildRedactionRegions = useCallback(
    (items) =>
      items
        .filter((d) => d.selected)
        .map((d) => ({
          id: d.id,
          category: d.category,
          bbox: d.bbox,
          points: d.points || undefined,
          stroke_width: d.stroke_width || undefined,
        })),
    []
  );

  const generateSanitizedPreview = useCallback(
    async (switchToPreview = true) => {
      if (!imageSession) return null;
      setWorkspaceError(null);
      setRedactLoading(true);
      try {
        const regions = buildRedactionRegions(detections);
        const resp = await redactImage(imageSession.imageId, {
          regions,
          effect: redactStyle,
          intensity,
          include_preview_data_url: true,
        });
        setSanitizedPreviewUrl(resp.preview_data_url);
        setSecurityNote(resp.security_note);
        setStatusMessage(`Sanitized preview generated (${resp.redacted_regions_count} region(s) masked with ${redactStyle}).`);
        if (switchToPreview) {
          onSetShowRedacted?.(true);
        }
        return resp;
      } catch (err) {
        setWorkspaceError(err.message || 'Failed to generate sanitized preview.');
        return null;
      } finally {
        setRedactLoading(false);
      }
    },
    [buildRedactionRegions, detections, imageSession, intensity, onSetShowRedacted, redactStyle]
  );

  // Refresh sanitized preview automatically when user switches to Sanitized View or modifies masks while viewing it
  useEffect(() => {
    if (showRedacted && imageSession) {
      const timer = setTimeout(() => {
        generateSanitizedPreview(false);
      }, 150);
      return () => clearTimeout(timer);
    }
  }, [showRedacted, redactStyle, intensity, detections, imageSession, generateSanitizedPreview]);

  const handleDownloadSanitized = useCallback(async () => {
    if (!imageSession) return;
    setWorkspaceError(null);
    setRedactLoading(true);
    try {
      const regions = buildRedactionRegions(detections);
      const resp = await redactImage(imageSession.imageId, {
        regions,
        effect: redactStyle,
        intensity,
        include_preview_data_url: true,
      });
      setSanitizedPreviewUrl(resp.preview_data_url);
      setSecurityNote(resp.security_note);
      const stem = imageSession.filename.replace(/\.[^.]+$/, '') || 'image';
      await downloadSanitizedPng(imageSession.imageId, `piiguard-sanitized-${stem}.png`);
      setStatusMessage(`Downloaded sanitized PNG (${resp.redacted_regions_count} region(s) redacted).`);
    } catch (err) {
      setWorkspaceError(err.message || 'Download failed.');
    } finally {
      setRedactLoading(false);
    }
  }, [buildRedactionRegions, detections, imageSession, intensity, redactStyle]);

  const handleClearSession = useCallback(async () => {
    if (imageSession?.imageId) {
      await deleteImageSession(imageSession.imageId).catch(() => {});
    }
    setImageSession(null);
    setHistory({ past: [], present: [], future: [] });
    setSanitizedPreviewUrl(null);
    setSelectedDetectionId(null);
    setEnginesUsed({});
    setSecurityNote('');
    setWorkspaceError(null);
    setStatusMessage('Session cleared. Temporary backend image deleted.');
  }, [imageSession]);

  const handleDeleteSelected = useCallback(() => {
    if (!selectedDetectionId) return;
    commitDetections((prev) => prev.filter((d) => d.id !== selectedDetectionId));
    setSelectedDetectionId(null);
  }, [commitDetections, selectedDetectionId]);

  // Keyboard shortcuts (Ctrl+Z, Ctrl+Y, Delete, Space pan)
  useEffect(() => {
    const onKeyDown = (e) => {
      if (e.target && ['INPUT', 'TEXTAREA'].includes(e.target.tagName)) return;
      if ((e.ctrlKey || e.metaKey) && e.key.toLowerCase() === 'z') {
        e.preventDefault();
        if (e.shiftKey) handleRedo();
        else handleUndo();
      } else if ((e.ctrlKey || e.metaKey) && e.key.toLowerCase() === 'y') {
        e.preventDefault();
        handleRedo();
      } else if ((e.key === 'Delete' || e.key === 'Backspace') && selectedDetectionId) {
        e.preventDefault();
        handleDeleteSelected();
      } else if (e.code === 'Space') {
        setSpacePressed(true);
      }
    };
    const onKeyUp = (e) => {
      if (e.code === 'Space') setSpacePressed(false);
    };
    window.addEventListener('keydown', onKeyDown);
    window.addEventListener('keyup', onKeyUp);
    return () => {
      window.removeEventListener('keydown', onKeyDown);
      window.removeEventListener('keyup', onKeyUp);
    };
  }, [handleDeleteSelected, handleRedo, handleUndo, selectedDetectionId]);

  const effectiveScale = fitScale * zoom;

  const eraseAtPoint = useCallback(
    (imgPt) => {
      commitDetections((prev) => {
        let changed = false;
        const next = [];
        for (const item of prev) {
          if (item.source === 'manual') {
            if (item.category === 'manual_brush' && item.points) {
              if (pointHitsBrushStroke(imgPt, item.points, item.stroke_width || brushSize, 12)) {
                changed = true;
                continue;
              }
            } else if (pointInBox(imgPt, item.bbox, 6)) {
              changed = true;
              continue;
            }
            next.push(item);
          } else if (item.selected && pointInBox(imgPt, item.bbox, 4)) {
            changed = true;
            next.push({ ...item, selected: false });
          } else {
            next.push(item);
          }
        }
        return changed ? next : prev;
      });
    },
    [brushSize, commitDetections]
  );

  // Canvas pointer handlers
  const handlePointerDown = (e) => {
    if (!imageSession || showRedacted) return;

    const isPanMode = activeTool === 'pan' || spacePressed || e.button === 1;
    if (isPanMode) {
      e.currentTarget.setPointerCapture(e.pointerId);
      pointerStateRef.current = {
        mode: 'pan',
        startClientX: e.clientX,
        startClientY: e.clientY,
        startPanX: pan.x,
        startPanY: pan.y,
      };
      return;
    }

    if (!stageRef.current) return;
    const stageRect = stageRef.current.getBoundingClientRect();
    const pt = clientToImagePoint(
      e.clientX,
      e.clientY,
      stageRect,
      imageSession.width,
      imageSession.height
    );

    if (activeTool === 'select') {
      // Hit test topmost detection
      const hit = [...detections].reverse().find((d) =>
        d.category === 'manual_brush' && d.points
          ? pointHitsBrushStroke(pt, d.points, d.stroke_width || 24, 6)
          : pointInBox(pt, d.bbox, 4)
      );
      setSelectedDetectionId(hit ? hit.id : null);
      return;
    }

    e.currentTarget.setPointerCapture(e.pointerId);

    if (activeTool === 'draw') {
      pointerStateRef.current = { mode: 'draw', start: pt };
      setDraftBox({ x: pt.x, y: pt.y, width: 0, height: 0 });
    } else if (activeTool === 'brush') {
      pointerStateRef.current = { mode: 'brush', points: [pt] };
      setDraftStroke({ points: [pt], strokeWidth: brushSize });
    } else if (activeTool === 'eraser') {
      pointerStateRef.current = { mode: 'eraser' };
      eraseAtPoint(pt);
    }
  };

  const handlePointerMove = (e) => {
    const state = pointerStateRef.current;
    if (!state || !imageSession) return;

    if (state.mode === 'pan') {
      setPan({
        x: state.startPanX + (e.clientX - state.startClientX),
        y: state.startPanY + (e.clientY - state.startClientY),
      });
      return;
    }

    if (!stageRef.current) return;
    const stageRect = stageRef.current.getBoundingClientRect();
    const pt = clientToImagePoint(
      e.clientX,
      e.clientY,
      stageRect,
      imageSession.width,
      imageSession.height
    );

    if (state.mode === 'draw') {
      setDraftBox(normalizeRect(state.start, pt, imageSession.width, imageSession.height));
    } else if (state.mode === 'brush') {
      const last = state.points[state.points.length - 1];
      if (Math.hypot(pt.x - last.x, pt.y - last.y) >= 2) {
        state.points = [...state.points, pt];
        setDraftStroke({ points: state.points, strokeWidth: brushSize });
      }
    } else if (state.mode === 'eraser') {
      eraseAtPoint(pt);
    }
  };

  const handlePointerUp = () => {
    const state = pointerStateRef.current;
    if (!state || !imageSession) return;
    pointerStateRef.current = null;

    if (state.mode === 'draw' && draftBox && draftBox.width >= 6 && draftBox.height >= 6) {
      const newBox = {
        id: `manual-box-${Date.now()}-${Math.random().toString(16).slice(2, 6)}`,
        category: 'manual_box',
        label: 'Manual Box',
        bbox: draftBox,
        confidence: 1.0,
        extracted_text: null,
        source: 'manual',
        review_status: 'confirmed',
        selected: true,
        risk_level: 'high',
        validation_note: 'Manual redaction region',
      };
      commitDetections((prev) => [...prev, newBox]);
      setSelectedDetectionId(newBox.id);
    } else if (state.mode === 'brush' && draftStroke && draftStroke.points.length >= 1) {
      const bbox = pointsToBoundingBox(
        draftStroke.points,
        draftStroke.strokeWidth,
        imageSession.width,
        imageSession.height
      );
      const newBrush = {
        id: `manual-brush-${Date.now()}-${Math.random().toString(16).slice(2, 6)}`,
        category: 'manual_brush',
        label: 'Manual Brush',
        bbox,
        points: draftStroke.points,
        stroke_width: draftStroke.strokeWidth,
        confidence: 1.0,
        extracted_text: null,
        source: 'manual',
        review_status: 'confirmed',
        selected: true,
        risk_level: 'high',
        validation_note: 'Manual painted mask',
      };
      commitDetections((prev) => [...prev, newBrush]);
      setSelectedDetectionId(newBrush.id);
    }

    setDraftBox(null);
    setDraftStroke(null);
  };

  const handleWheelZoom = (e) => {
    if (!imageSession) return;
    e.preventDefault();
    const factor = e.deltaY < 0 ? 1.12 : 0.89;
    setZoom((z) => Math.max(0.25, Math.min(5, Number((z * factor).toFixed(3)))));
  };

  const handleSelectAll = () => {
    commitDetections((prev) => prev.map((d) => ({ ...d, selected: true })));
  };

  const handleDeselectAll = () => {
    commitDetections((prev) => prev.map((d) => ({ ...d, selected: false })));
  };

  const toggleDetectionSelection = (id) => {
    commitDetections((prev) =>
      prev.map((d) => (d.id === id ? { ...d, selected: !d.selected } : d))
    );
  };

  const removeDetectionById = (id) => {
    commitDetections((prev) => prev.filter((d) => d.id !== id));
    if (selectedDetectionId === id) setSelectedDetectionId(null);
  };

  const filteredDetections = useMemo(() => {
    const q = searchQuery.trim().toLowerCase();
    return detections.filter((d) => {
      if (categoryFilter === 'manual') {
        if (d.source !== 'manual') return false;
      } else if (categoryFilter !== 'all' && d.category !== categoryFilter) {
        return false;
      }
      if (!q) return true;
      const hay = `${d.label} ${d.category} ${d.validation_note || ''} ${d.category !== 'qr_code' ? d.extracted_text || '' : ''}`.toLowerCase();
      return hay.includes(q);
    });
  }, [categoryFilter, detections, searchQuery]);

  const selectedCount = useMemo(() => detections.filter((d) => d.selected).length, [detections]);

  const cursorStyle = useMemo(() => {
    if (showRedacted) return 'default';
    if (activeTool === 'pan' || spacePressed) return 'grab';
    if (activeTool === 'draw' || activeTool === 'brush') return 'crosshair';
    if (activeTool === 'eraser') return 'cell';
    return 'default';
  }, [activeTool, showRedacted, spacePressed]);

  return (
    <div className="flex-1 flex overflow-hidden relative min-h-0">
      <input
        ref={fileDropInputRef}
        type="file"
        accept=".png,.jpg,.jpeg,.webp,.bmp,image/png,image/jpeg,image/webp,image/bmp"
        className="hidden"
        onChange={(e) => {
          const f = e.target.files?.[0];
          if (f) processImageFile(f);
          e.target.value = '';
        }}
      />

      {/* Left/Center Canvas Workspace */}
      <section className="flex-1 flex flex-col bg-[#05070B]/90 relative border-r border-slate-800/80 overflow-hidden min-w-0">
        {/* Top Toolbar */}
        <div className="min-h-12 border-b border-slate-800/80 bg-[#0B0F19]/80 px-3 py-1.5 flex flex-wrap items-center justify-between gap-2 z-20">
          {/* Drawing / Selection Tools */}
          <div className="flex items-center gap-1 bg-slate-900/90 p-1 rounded-lg border border-slate-800">
            {[
              { id: 'select', label: 'Select', Icon: MousePointer },
              { id: 'draw', label: 'Draw Box', Icon: Square },
              { id: 'brush', label: 'Brush', Icon: Paintbrush },
              { id: 'eraser', label: 'Eraser', Icon: Eraser },
              { id: 'pan', label: 'Pan', Icon: Hand },
            ].map(({ id, label, Icon }) => (
              <button
                key={id}
                type="button"
                onClick={() => setActiveTool(id)}
                className={`px-2 py-1 rounded text-xs flex items-center gap-1.5 font-medium transition ${
                  activeTool === id
                    ? 'bg-emerald-500/20 text-emerald-400 border border-emerald-500/30'
                    : 'text-slate-400 hover:text-white hover:bg-slate-800/60'
                }`}
                title={label}
              >
                <Icon className="w-3.5 h-3.5" />
                <span className="hidden xl:inline">{label}</span>
              </button>
            ))}
          </div>

          {/* Brush Size when brush is active */}
          {activeTool === 'brush' && (
            <div className="flex items-center gap-2 text-[11px] font-mono text-slate-300 bg-slate-900/80 px-2.5 py-1 rounded-lg border border-slate-800">
              <span>Size: {brushSize}px</span>
              <input
                type="range"
                min={8}
                max={80}
                value={brushSize}
                onChange={(e) => setBrushSize(Number(e.target.value))}
                className="w-20 accent-emerald-400 cursor-pointer"
              />
            </div>
          )}

          {/* Undo / Redo + Delete */}
          <div className="flex items-center gap-1 bg-slate-900/90 p-1 rounded-lg border border-slate-800">
            <button
              type="button"
              onClick={handleUndo}
              disabled={!canUndo}
              className="p-1.5 rounded text-slate-300 hover:bg-slate-800 disabled:opacity-30 disabled:pointer-events-none transition"
              title="Undo (Ctrl+Z)"
            >
              <Undo2 className="w-3.5 h-3.5" />
            </button>
            <button
              type="button"
              onClick={handleRedo}
              disabled={!canRedo}
              className="p-1.5 rounded text-slate-300 hover:bg-slate-800 disabled:opacity-30 disabled:pointer-events-none transition"
              title="Redo (Ctrl+Y)"
            >
              <Redo2 className="w-3.5 h-3.5" />
            </button>
            <button
              type="button"
              onClick={handleDeleteSelected}
              disabled={!selectedDetectionId}
              className="p-1.5 rounded text-red-400 hover:bg-red-500/10 disabled:opacity-30 disabled:pointer-events-none transition"
              title="Delete Selected Detection (Del)"
            >
              <Trash2 className="w-3.5 h-3.5" />
            </button>
          </div>

          {/* Zoom Controls */}
          <div className="flex items-center gap-1 bg-slate-900/90 p-1 rounded-lg border border-slate-800 text-xs font-mono">
            <button
              type="button"
              onClick={() => setZoom((z) => Math.max(0.25, Number((z * 0.85).toFixed(2))))}
              disabled={!imageSession}
              className="p-1 rounded text-slate-300 hover:bg-slate-800 disabled:opacity-30"
              title="Zoom Out"
            >
              <ZoomOut className="w-3.5 h-3.5" />
            </button>
            <span className="px-1.5 text-slate-300 min-w-[46px] text-center">
              {Math.round(zoom * 100)}%
            </span>
            <button
              type="button"
              onClick={() => setZoom((z) => Math.min(5, Number((z * 1.18).toFixed(2))))}
              disabled={!imageSession}
              className="p-1 rounded text-slate-300 hover:bg-slate-800 disabled:opacity-30"
              title="Zoom In"
            >
              <ZoomIn className="w-3.5 h-3.5" />
            </button>
            <button
              type="button"
              onClick={resetZoomFit}
              disabled={!imageSession}
              className="p-1 rounded text-slate-300 hover:bg-slate-800 disabled:opacity-30"
              title="Fit to Viewport"
            >
              <Maximize2 className="w-3.5 h-3.5" />
            </button>
          </div>

          {/* Effect Switcher */}
          <div className="flex items-center gap-2">
            <div className="flex items-center gap-1 bg-slate-900/90 p-1 rounded-lg border border-slate-800 text-[11px]">
              {['blur', 'pixelate', 'black'].map((style) => (
                <button
                  key={style}
                  type="button"
                  onClick={() => setRedactStyle(style)}
                  className={`px-2 py-0.5 rounded font-mono uppercase font-semibold transition ${
                    redactStyle === style
                      ? 'bg-emerald-500 text-slate-950 font-bold'
                      : 'text-slate-400 hover:text-white'
                  }`}
                >
                  {style}
                </button>
              ))}
            </div>
            {redactStyle !== 'black' && (
              <input
                type="range"
                min={6}
                max={48}
                value={intensity}
                onChange={(e) => setIntensity(Number(e.target.value))}
                className="w-16 accent-emerald-400 cursor-pointer"
                title={`Effect strength: ${intensity}`}
              />
            )}
          </div>

          {/* Overlay Toggle */}
          <button
            type="button"
            onClick={() => setShowOverlays((s) => !s)}
            className="px-2.5 py-1 rounded-lg border border-slate-700 bg-slate-800/80 hover:bg-slate-700 text-slate-200 text-xs flex items-center gap-1.5 transition"
          >
            {showOverlays ? (
              <>
                <Eye className="w-3.5 h-3.5 text-emerald-400" />
                <span>Hide Overlays</span>
              </>
            ) : (
              <>
                <EyeOff className="w-3.5 h-3.5 text-amber-400" />
                <span>Show Overlays</span>
              </>
            )}
          </button>
        </div>

        {/* Preview Mode Strip */}
        {imageSession && (
          <div className="px-4 py-1.5 border-b border-slate-800/60 bg-[#080C14] flex flex-wrap items-center justify-between gap-2 text-[11px] font-mono">
            <div className="flex items-center gap-2 text-slate-400">
              <span className="text-slate-200 font-semibold">{imageSession.filename}</span>
              <span>•</span>
              <span>
                {imageSession.width}×{imageSession.height}px
              </span>
              {enginesUsed.face && (
                <>
                  <span>•</span>
                  <span className="text-teal-400">
                    Face: {enginesUsed.face} | OCR: {enginesUsed.ocr || 'standby'}
                  </span>
                </>
              )}
            </div>
            <div className="flex items-center gap-1 bg-slate-900 p-0.5 rounded-lg border border-slate-800">
              <button
                type="button"
                onClick={() => onSetShowRedacted?.(false)}
                className={`px-2.5 py-0.5 rounded transition ${
                  !showRedacted
                    ? 'bg-teal-500/20 text-teal-300 border border-teal-500/30 font-semibold'
                    : 'text-slate-400 hover:text-slate-200'
                }`}
              >
                Original + Overlays
              </button>
              <button
                type="button"
                onClick={() => generateSanitizedPreview(true)}
                className={`px-2.5 py-0.5 rounded transition ${
                  showRedacted
                    ? 'bg-emerald-500/20 text-emerald-300 border border-emerald-500/30 font-semibold'
                    : 'text-slate-400 hover:text-slate-200'
                }`}
              >
                {redactLoading ? 'Rendering…' : 'Sanitized Preview'}
              </button>
            </div>
          </div>
        )}

        {/* Main Interactive Canvas Viewport */}
        <div
          ref={viewportRef}
          onWheel={handleWheelZoom}
          onDragOver={(e) => e.preventDefault()}
          onDrop={(e) => {
            e.preventDefault();
            const f = e.dataTransfer.files?.[0];
            if (f) processImageFile(f);
          }}
          onPointerDown={handlePointerDown}
          onPointerMove={handlePointerMove}
          onPointerUp={handlePointerUp}
          onPointerCancel={handlePointerUp}
          style={{ cursor: cursorStyle }}
          className="flex-1 relative overflow-hidden bg-slate-950/90 touch-none select-none"
        >
          {!imageSession ? (
            <div className="w-full h-full flex items-center justify-center p-6">
              <div className="max-w-lg w-full rounded-2xl border border-dashed border-teal-500/30 bg-[#0A0D14]/80 p-10 text-center space-y-4 shadow-2xl">
                <div className="w-14 h-14 mx-auto rounded-2xl bg-teal-500/10 border border-teal-500/30 flex items-center justify-center">
                  <Upload className="w-7 h-7 text-teal-400" />
                </div>
                <div>
                  <h3 className="text-base font-bold text-slate-100">
                    Local-First Visual Privacy Workspace
                  </h3>
                  <p className="text-xs text-slate-400 mt-1.5 leading-relaxed">
                    Drop an image here or upload a PNG, JPG, WEBP, or BMP file. All Face, QR,
                    PaddleOCR, and PII detection runs strictly on your local machine.
                  </p>
                </div>
                <div className="flex items-center justify-center gap-3 pt-2">
                  <button
                    type="button"
                    onClick={() => fileDropInputRef.current?.click()}
                    className="px-4 py-2 rounded-xl bg-teal-500 hover:bg-teal-400 text-slate-950 font-bold text-xs transition shadow-lg shadow-teal-500/20 flex items-center gap-2"
                  >
                    <Upload className="w-4 h-4" />
                    <span>Upload Image</span>
                  </button>
                  {onTriggerUpload && (
                    <button
                      type="button"
                      onClick={onTriggerUpload}
                      className="px-4 py-2 rounded-xl bg-slate-900 hover:bg-slate-800 border border-slate-700 text-slate-200 text-xs font-medium transition"
                    >
                      Browse Any File
                    </button>
                  )}
                </div>
              </div>
            </div>
          ) : (
            <div
              ref={stageRef}
              style={{
                width: `${imageSession.width}px`,
                height: `${imageSession.height}px`,
                transform: `translate(${pan.x}px, ${pan.y}px) scale(${effectiveScale})`,
                transformOrigin: '0 0',
              }}
              className="absolute top-0 left-0 shadow-2xl border border-slate-800 bg-slate-950"
            >
              {/* Underlying Image: Original or Backend-Rendered Sanitized Image */}
              <img
                src={showRedacted && sanitizedPreviewUrl ? sanitizedPreviewUrl : imageSession.originalUrl}
                alt={showRedacted ? 'Sanitized image preview' : 'Original uploaded image'}
                draggable={false}
                className="w-full h-full block pointer-events-none select-none"
              />

              {/* Interactive Detection & Manual Box Overlays (shown in Original mode when overlays enabled) */}
              {!showRedacted && showOverlays && (
                <>
                  {detections
                    .filter((d) => d.category !== 'manual_brush')
                    .map((det) => {
                      const meta = CATEGORY_META[det.category] || CATEGORY_META.pii_other;
                      const isSelectedBox = det.id === selectedDetectionId;
                      return (
                        <div
                          key={det.id}
                          style={{
                            left: `${det.bbox.x}px`,
                            top: `${det.bbox.y}px`,
                            width: `${det.bbox.width}px`,
                            height: `${det.bbox.height}px`,
                            borderColor: det.selected ? meta.color : '#64748b',
                            backgroundColor: det.selected
                              ? redactStyle === 'black'
                                ? 'rgba(0,0,0,0.68)'
                                : `${meta.color}28`
                              : 'rgba(100,116,139,0.12)',
                            boxShadow: isSelectedBox ? `0 0 0 2px #ffffff, 0 0 18px ${meta.color}` : undefined,
                            borderWidth: `${Math.max(1.5, 2 / effectiveScale)}px`,
                            borderStyle: det.selected ? 'solid' : 'dashed',
                          }}
                          className="absolute rounded-sm pointer-events-none"
                        >
                          <div
                            style={{
                              transform: `scale(${Math.min(1.4, Math.max(0.65, 1 / effectiveScale))})`,
                              transformOrigin: 'bottom left',
                              backgroundColor: det.selected ? meta.color : '#475569',
                            }}
                            className="absolute -top-5 left-0 text-slate-950 font-mono text-[10px] font-bold px-1.5 py-0.5 rounded whitespace-nowrap shadow"
                          >
                            {det.label}
                            {typeof det.confidence === 'number'
                              ? ` • ${(det.confidence * 100).toFixed(0)}%`
                              : ''}
                          </div>
                        </div>
                      );
                    })}

                  {/* SVG layer for Manual Brush Strokes & Live Drafts */}
                  <svg
                    viewBox={`0 0 ${imageSession.width} ${imageSession.height}`}
                    className="absolute inset-0 w-full h-full pointer-events-none"
                  >
                    {detections
                      .filter((d) => d.category === 'manual_brush' && d.points?.length)
                      .map((det) => {
                        const ptsAttr = det.points.map((p) => `${p.x},${p.y}`).join(' ');
                        const isSel = det.id === selectedDetectionId;
                        return (
                          <polyline
                            key={det.id}
                            points={ptsAttr}
                            fill="none"
                            stroke={
                              !det.selected
                                ? 'rgba(100,116,139,0.35)'
                                : redactStyle === 'black'
                                  ? 'rgba(0,0,0,0.85)'
                                  : 'rgba(20,184,166,0.65)'
                            }
                            strokeWidth={det.stroke_width || 24}
                            strokeLinecap="round"
                            strokeLinejoin="round"
                            strokeDasharray={isSel ? '8 4' : undefined}
                          />
                        );
                      })}

                    {draftStroke && draftStroke.points.length > 0 && (
                      <polyline
                        points={draftStroke.points.map((p) => `${p.x},${p.y}`).join(' ')}
                        fill="none"
                        stroke="rgba(16,185,129,0.75)"
                        strokeWidth={draftStroke.strokeWidth}
                        strokeLinecap="round"
                        strokeLinejoin="round"
                      />
                    )}
                  </svg>

                  {/* Live Draw-Box Draft */}
                  {draftBox && draftBox.width > 1 && draftBox.height > 1 && (
                    <div
                      style={{
                        left: `${draftBox.x}px`,
                        top: `${draftBox.y}px`,
                        width: `${draftBox.width}px`,
                        height: `${draftBox.height}px`,
                        borderWidth: `${Math.max(1.5, 2 / effectiveScale)}px`,
                      }}
                      className="absolute border-emerald-400 bg-emerald-500/20 border-dashed pointer-events-none"
                    />
                  )}
                </>
              )}
            </div>
          )}

          {/* Status / Loading / Error Overlays */}
          {(uploadLoading || detectLoading || redactLoading) && (
            <div className="absolute bottom-3 left-3 rounded-lg bg-slate-950/90 border border-teal-500/40 px-3 py-1.5 text-xs text-teal-300 font-mono shadow-lg">
              {uploadLoading
                ? 'Uploading & validating image…'
                : detectLoading
                  ? 'Running local Face / QR / PaddleOCR / PII models…'
                  : 'Rendering pixel-level redaction…'}
            </div>
          )}
          {workspaceError && (
            <div className="absolute bottom-3 right-3 max-w-md rounded-lg bg-red-950/95 border border-red-500/50 px-3 py-2 text-xs text-red-200 flex items-center gap-2 shadow-lg">
              <AlertTriangle className="w-4 h-4 text-red-400 shrink-0" />
              <span>{workspaceError}</span>
            </div>
          )}
        </div>

        {/* Bottom Status Bar */}
        <div className="h-8 border-t border-slate-800/80 bg-[#0A0D14] px-4 flex items-center justify-between text-[11px] font-mono text-slate-400">
          <span className="truncate">{statusMessage}</span>
          <span className="text-slate-500 hidden md:inline">
            Scroll to zoom • Space+Drag or Pan tool to move • Del removes selected
          </span>
        </div>
      </section>

      {/* Right Panel: Detections & Redaction Controls */}
      <aside className="w-[400px] flex flex-col bg-[#0B0F19]/95 backdrop-blur-xl shrink-0 min-h-0">
        <div className="p-4 border-b border-slate-800/80 space-y-3">
          <div className="flex items-center justify-between">
            <h3 className="text-sm font-bold text-white tracking-wide flex items-center gap-2">
              <span>Visual Sensitive Items</span>
              <span className="text-xs font-mono bg-emerald-500/20 text-emerald-400 px-2 py-0.5 rounded-full border border-emerald-500/30">
                {selectedCount}/{detections.length} Active
              </span>
            </h3>
            {imageSession && (
              <button
                type="button"
                onClick={handleRescan}
                disabled={detectLoading}
                className="text-[11px] font-mono text-teal-400 hover:text-teal-300 flex items-center gap-1 disabled:opacity-40"
                title="Re-run local detection"
              >
                <RefreshCw className={`w-3 h-3 ${detectLoading ? 'animate-spin' : ''}`} />
                <span>Re-scan</span>
              </button>
            )}
          </div>

          {/* Search Filter */}
          <div className="relative">
            <Search className="w-3.5 h-3.5 absolute left-3 top-2.5 text-slate-500" />
            <input
              type="text"
              value={searchQuery}
              onChange={(e) => setSearchQuery(e.target.value)}
              placeholder="Filter detections by label, category, text..."
              className="w-full bg-slate-900/90 border border-slate-800 rounded-lg pl-9 pr-3 py-1.5 text-xs text-slate-200 placeholder-slate-500 focus:outline-none focus:border-emerald-500/50"
            />
          </div>

          {/* Category Filter Pills */}
          <div className="flex flex-wrap gap-1">
            {FILTER_TABS.map((tab) => (
              <button
                key={tab.id}
                type="button"
                onClick={() => setCategoryFilter(tab.id)}
                className={`px-2 py-0.5 rounded text-[10px] font-mono transition border ${
                  categoryFilter === tab.id
                    ? 'bg-teal-500/20 text-teal-300 border-teal-500/40'
                    : 'bg-slate-900/70 text-slate-400 border-slate-800 hover:text-slate-200'
                }`}
              >
                {tab.label}
              </button>
            ))}
          </div>

          {/* Bulk Select / Deselect */}
          <div className="flex items-center justify-between gap-2 text-[11px]">
            <div className="flex items-center gap-2">
              <button
                type="button"
                onClick={handleSelectAll}
                disabled={detections.length === 0}
                className="px-2 py-1 rounded bg-slate-900 border border-slate-800 text-slate-300 hover:border-teal-500/40 disabled:opacity-40"
              >
                Select All
              </button>
              <button
                type="button"
                onClick={handleDeselectAll}
                disabled={detections.length === 0}
                className="px-2 py-1 rounded bg-slate-900 border border-slate-800 text-slate-300 hover:border-slate-700 disabled:opacity-40"
              >
                Deselect All
              </button>
            </div>
            {imageSession && (
              <button
                type="button"
                onClick={handleClearSession}
                className="text-red-400 hover:text-red-300 font-mono"
              >
                Clear Image
              </button>
            )}
          </div>
        </div>

        {/* Detections List */}
        <div className="flex-1 overflow-y-auto p-4 space-y-2.5 min-h-0">
          {!imageSession ? (
            <p className="text-xs text-slate-400">
              No image loaded. Upload an image to detect faces, QR codes, and OCR-based PII locally.
            </p>
          ) : filteredDetections.length === 0 ? (
            <p className="text-xs text-slate-400">
              {detectLoading
                ? 'Analyzing image locally...'
                : 'No matching detections. Use Draw Box or Brush to mask regions manually.'}
            </p>
          ) : (
            filteredDetections.map((det) => {
              const meta = CATEGORY_META[det.category] || CATEGORY_META.pii_other;
              const isSelectedCard = det.id === selectedDetectionId;
              return (
                <div
                  key={det.id}
                  onClick={() => setSelectedDetectionId(det.id)}
                  className={`rounded-xl border p-3 transition cursor-pointer ${
                    isSelectedCard
                      ? 'bg-slate-900 border-teal-400/60 shadow-lg shadow-teal-500/10'
                      : 'bg-slate-900/60 border-slate-800 hover:border-slate-700'
                  }`}
                >
                  <div className="flex items-start justify-between gap-2">
                    <div className="min-w-0 space-y-1">
                      <div className="flex items-center gap-1.5 flex-wrap">
                        <span
                          className={`text-[10px] font-mono px-1.5 py-0.5 rounded border ${meta.badgeClass}`}
                        >
                          {meta.label}
                        </span>
                        <span className="text-xs font-semibold text-slate-100 truncate">
                          {det.label}
                        </span>
                        {typeof det.confidence === 'number' && (
                          <span className="text-[10px] font-mono text-emerald-400">
                            {(det.confidence * 100).toFixed(1)}%
                          </span>
                        )}
                      </div>

                      {/* Do not expose decoded QR text */}
                      {det.category !== 'qr_code' && det.extracted_text && (
                        <div className="text-[11px] font-mono text-slate-300 bg-slate-950/80 px-2 py-1 rounded border border-slate-800/80 truncate">
                          {det.extracted_text}
                        </div>
                      )}

                      {det.validation_note && (
                        <p className="text-[10px] text-slate-400 leading-snug">
                          {det.validation_note}
                        </p>
                      )}
                      <p className="text-[10px] font-mono text-slate-500">
                        {Math.round(det.bbox.width)}×{Math.round(det.bbox.height)}px at (
                        {Math.round(det.bbox.x)}, {Math.round(det.bbox.y)}) • {det.source}
                      </p>
                    </div>

                    <div
                      className="flex items-center gap-2 shrink-0"
                      onClick={(e) => e.stopPropagation()}
                    >
                      <input
                        type="checkbox"
                        checked={!!det.selected}
                        onChange={() => toggleDetectionSelection(det.id)}
                        className="w-4 h-4 accent-emerald-500 cursor-pointer"
                        aria-label={`Toggle redaction for ${det.label}`}
                      />
                      <button
                        type="button"
                        onClick={() => removeDetectionById(det.id)}
                        className="p-1 rounded text-slate-500 hover:text-red-400 hover:bg-red-500/10 transition"
                        title="Remove detection"
                      >
                        <Trash2 className="w-3.5 h-3.5" />
                      </button>
                    </div>
                  </div>
                </div>
              );
            })
          )}
        </div>

        {/* Footer Actions & Security Notes */}
        <div className="p-4 border-t border-slate-800/80 bg-[#0B0F19] space-y-2.5 shrink-0">
          {redactStyle === 'blur' && (
            <div className="p-2.5 rounded-lg bg-amber-500/10 border border-amber-500/30 flex items-start gap-2 text-[11px] text-amber-200">
              <ShieldAlert className="w-4 h-4 text-amber-400 shrink-0 mt-0.5" />
              <span>
                Blur is not guaranteed irreversible. Select <strong>Pixelate</strong> or{' '}
                <strong>Black</strong> for stronger concealment.
              </span>
            </div>
          )}

          {securityNote && (
            <div className="text-[10px] font-mono text-teal-300/90 bg-teal-500/5 border border-teal-500/20 rounded-lg px-2.5 py-1.5">
              {securityNote}
            </div>
          )}

          <div className="flex gap-2">
            <button
              type="button"
              disabled={!imageSession || redactLoading}
              onClick={() => generateSanitizedPreview(true)}
              className="flex-1 py-2.5 rounded-xl bg-slate-800 hover:bg-slate-700 border border-slate-700 disabled:opacity-40 text-slate-100 font-semibold text-xs transition flex items-center justify-center gap-1.5"
            >
              <Eye className="w-3.5 h-3.5 text-teal-400" />
              <span>Preview Sanitized</span>
            </button>
            <button
              type="button"
              disabled={!imageSession || redactLoading}
              onClick={handleDownloadSanitized}
              className="flex-1 py-2.5 rounded-xl bg-emerald-500 hover:bg-emerald-400 disabled:opacity-40 text-slate-950 font-bold text-xs tracking-wide shadow-lg shadow-emerald-500/20 transition flex items-center justify-center gap-1.5"
            >
              <Download className="w-3.5 h-3.5 stroke-[2.5]" />
              <span>Download PNG</span>
            </button>
          </div>
        </div>
      </aside>
    </div>
  );
}
