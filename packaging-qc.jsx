import React, { useState, useRef, useEffect } from 'react';
import { Upload, AlertCircle, CheckCircle2, Loader2, FileText, Clock, User, Trash2, ChevronRight, X } from 'lucide-react';

export default function PackagingQC() {
  const [view, setView] = useState('compare'); // 'compare' or 'history'
  const [fileA, setFileA] = useState(null);
  const [fileB, setFileB] = useState(null);
  const [imageAUrl, setImageAUrl] = useState(null);
  const [imageBUrl, setImageBUrl] = useState(null);
  const [sku, setSku] = useState('');
  const [userName, setUserName] = useState('');
  const [analyzing, setAnalyzing] = useState(false);
  const [results, setResults] = useState(null);
  const [error, setError] = useState(null);
  const [history, setHistory] = useState([]);
  const [selectedHistory, setSelectedHistory] = useState(null);
  const [hoveredChange, setHoveredChange] = useState(null);

  const imageARef = useRef(null);
  const imageBRef = useRef(null);

  // Load history on mount
  useEffect(() => {
    loadHistory();
  }, []);

  const loadHistory = async () => {
    try {
      const result = await window.storage.list('qc:');
      if (result && result.keys) {
        const records = await Promise.all(
          result.keys.map(async (key) => {
            try {
              const rec = await window.storage.get(key);
              return rec ? JSON.parse(rec.value) : null;
            } catch { return null; }
          })
        );
        setHistory(records.filter(Boolean).sort((a, b) => b.timestamp - a.timestamp));
      }
    } catch (e) {
      console.log('No history yet');
    }
  };

  const fileToDataUrl = (file) => {
    return new Promise((resolve, reject) => {
      const reader = new FileReader();
      reader.onload = () => resolve(reader.result);
      reader.onerror = reject;
      reader.readAsDataURL(file);
    });
  };

  const handleFileUpload = async (file, slot) => {
    if (!file) return;
    const url = await fileToDataUrl(file);
    if (slot === 'A') {
      setFileA(file);
      setImageAUrl(url);
    } else {
      setFileB(file);
      setImageBUrl(url);
    }
    setResults(null);
    setError(null);
  };

  const runAnalysis = async () => {
    if (!fileA || !fileB) {
      setError('Please upload both versions');
      return;
    }
    if (!sku.trim()) {
      setError('Please enter an SKU or product code');
      return;
    }

    setAnalyzing(true);
    setError(null);
    setResults(null);

    try {
      const base64A = imageAUrl.split(',')[1];
      const base64B = imageBUrl.split(',')[1];
      const mediaTypeA = fileA.type;
      const mediaTypeB = fileB.type;

      const isImage = (mt) => mt.startsWith('image/');
      const blockType = (mt) => isImage(mt) ? 'image' : 'document';

      const prompt = `You are a packaging design quality checker for a retail agency. Compare VERSION A (first file) and VERSION B (second file) of the same packaging artwork. Identify ALL differences between them across these categories:

1. TEXT: copy changes, nutrition numbers, legal text, ingredient lists, barcodes, any typography content
2. MISSING/ADDED: elements present in one version but not the other (logos, icons, certifications, badges)
3. POSITION/LAYOUT: elements that have moved or shifted
4. COLOR: any color differences in backgrounds, text, or graphics
5. FONT: differences in font family, weight, size, or style

For each difference, provide:
- category (one of: TEXT, MISSING_ADDED, POSITION, COLOR, FONT)
- description (clear, specific — what changed from A to B)
- severity (HIGH for legal/nutrition/numbers, MEDIUM for text copy, LOW for aesthetic)
- locationA: approximate location in Version A as {x, y, width, height} with values 0-100 (percentage of image dimensions). Use null if the element is not present in A.
- locationB: same for Version B. Use null if not present in B.
- oldValue: the value in A (or "not present")
- newValue: the value in B (or "not present")

Respond ONLY with valid JSON in this exact format, no markdown fences, no preamble:
{
  "summary": "one-sentence summary of overall changes",
  "totalChanges": number,
  "changes": [ {category, description, severity, locationA, locationB, oldValue, newValue}, ... ]
}

If the two files appear identical, return {"summary": "No changes detected", "totalChanges": 0, "changes": []}.`;

      const response = await fetch("https://api.anthropic.com/v1/messages", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          model: "claude-sonnet-4-20250514",
          max_tokens: 1000,
          messages: [{
            role: "user",
            content: [
              { type: "text", text: "VERSION A:" },
              {
                type: blockType(mediaTypeA),
                source: { type: "base64", media_type: mediaTypeA, data: base64A }
              },
              { type: "text", text: "VERSION B:" },
              {
                type: blockType(mediaTypeB),
                source: { type: "base64", media_type: mediaTypeB, data: base64B }
              },
              { type: "text", text: prompt }
            ]
          }]
        })
      });

      const data = await response.json();
      if (data.error) throw new Error(data.error.message || 'API error');

      const text = data.content
        .filter(b => b.type === 'text')
        .map(b => b.text)
        .join('\n')
        .replace(/```json|```/g, '')
        .trim();

      const parsed = JSON.parse(text);
      setResults(parsed);

      // Save to database
      const record = {
        id: `qc_${Date.now()}`,
        sku: sku.trim().toUpperCase(),
        user: userName.trim() || 'Anonymous',
        timestamp: Date.now(),
        dateStr: new Date().toLocaleString(),
        fileAName: fileA.name,
        fileBName: fileB.name,
        imageAUrl,
        imageBUrl,
        summary: parsed.summary,
        totalChanges: parsed.totalChanges,
        changes: parsed.changes
      };

      await window.storage.set(`qc:${record.id}`, JSON.stringify(record));
      loadHistory();

    } catch (e) {
      console.error(e);
      setError(`Analysis failed: ${e.message}. This can happen if the PDF is too large or the format isn't supported. Try with smaller images or different files.`);
    } finally {
      setAnalyzing(false);
    }
  };

  const deleteRecord = async (id) => {
    try {
      await window.storage.delete(`qc:${id}`);
      loadHistory();
      if (selectedHistory?.id === id) setSelectedHistory(null);
    } catch (e) {
      console.error(e);
    }
  };

  const reset = () => {
    setFileA(null); setFileB(null);
    setImageAUrl(null); setImageBUrl(null);
    setResults(null); setError(null);
    setSku(''); setHoveredChange(null);
  };

  const severityColor = (sev) => {
    if (sev === 'HIGH') return '#DC2626';
    if (sev === 'MEDIUM') return '#EA580C';
    return '#CA8A04';
  };

  const categoryLabel = (cat) => {
    const map = {
      TEXT: 'Text',
      MISSING_ADDED: 'Missing/Added',
      POSITION: 'Position',
      COLOR: 'Color',
      FONT: 'Font'
    };
    return map[cat] || cat;
  };

  const displayData = selectedHistory || (results ? {
    imageAUrl, imageBUrl, changes: results.changes,
    summary: results.summary, totalChanges: results.totalChanges,
    sku, fileAName: fileA?.name, fileBName: fileB?.name
  } : null);

  return (
    <div style={{
      fontFamily: "'Inter', -apple-system, sans-serif",
      background: '#FAFAF7',
      minHeight: '100vh',
      color: '#1A1A1A'
    }}>
      <style>{`
        @import url('https://fonts.googleapis.com/css2?family=Fraunces:wght@400;600;800&family=JetBrains+Mono:wght@400;600&family=Inter:wght@400;500;600;700&display=swap');

        .mono { font-family: 'JetBrains Mono', monospace; }
        .display { font-family: 'Fraunces', serif; letter-spacing: -0.02em; }

        .btn {
          padding: 12px 20px;
          border: 1.5px solid #1A1A1A;
          background: #1A1A1A;
          color: #FAFAF7;
          font-family: 'JetBrains Mono', monospace;
          font-size: 12px;
          font-weight: 600;
          letter-spacing: 0.08em;
          text-transform: uppercase;
          cursor: pointer;
          transition: all 0.2s;
        }
        .btn:hover { background: #FAFAF7; color: #1A1A1A; }
        .btn:disabled { opacity: 0.4; cursor: not-allowed; }

        .btn-secondary {
          background: transparent;
          color: #1A1A1A;
        }
        .btn-secondary:hover { background: #1A1A1A; color: #FAFAF7; }

        .input-field {
          padding: 10px 14px;
          border: 1.5px solid #1A1A1A;
          background: #FAFAF7;
          font-family: 'JetBrains Mono', monospace;
          font-size: 13px;
          width: 100%;
          outline: none;
        }
        .input-field:focus { background: white; }

        .upload-slot {
          border: 2px dashed #1A1A1A;
          padding: 40px 20px;
          text-align: center;
          cursor: pointer;
          transition: all 0.2s;
          background: transparent;
          min-height: 280px;
          display: flex;
          flex-direction: column;
          align-items: center;
          justify-content: center;
        }
        .upload-slot:hover { background: #F0EFE8; }
        .upload-slot.filled { border-style: solid; padding: 12px; min-height: auto; }

        .change-card {
          border: 1px solid #1A1A1A;
          padding: 14px;
          margin-bottom: 8px;
          background: white;
          cursor: pointer;
          transition: all 0.15s;
        }
        .change-card:hover { background: #F0EFE8; transform: translateX(2px); }
        .change-card.active { background: #1A1A1A; color: #FAFAF7; }

        .tab {
          padding: 10px 18px;
          font-family: 'JetBrains Mono', monospace;
          font-size: 11px;
          font-weight: 600;
          letter-spacing: 0.1em;
          text-transform: uppercase;
          cursor: pointer;
          border: none;
          background: transparent;
          border-bottom: 2px solid transparent;
          color: #666;
        }
        .tab.active { color: #1A1A1A; border-bottom-color: #1A1A1A; }
      `}</style>

      {/* Header */}
      <header style={{
        borderBottom: '1.5px solid #1A1A1A',
        padding: '20px 40px',
        display: 'flex',
        justifyContent: 'space-between',
        alignItems: 'center',
        background: '#FAFAF7',
        position: 'sticky',
        top: 0,
        zIndex: 10
      }}>
        <div>
          <div className="mono" style={{ fontSize: 10, letterSpacing: '0.2em', color: '#666', marginBottom: 4 }}>
            25S · QUALITY CONTROL
          </div>
          <div className="display" style={{ fontSize: 26, fontWeight: 800, lineHeight: 1 }}>
            Packaging Diff<span style={{ color: '#DC2626' }}>.</span>
          </div>
        </div>
        <div style={{ display: 'flex', gap: 4 }}>
          <button
            className={`tab ${view === 'compare' ? 'active' : ''}`}
            onClick={() => { setView('compare'); setSelectedHistory(null); }}
          >
            New Check
          </button>
          <button
            className={`tab ${view === 'history' ? 'active' : ''}`}
            onClick={() => setView('history')}
          >
            History [{history.length}]
          </button>
        </div>
      </header>

      <main style={{ padding: '32px 40px', maxWidth: 1600, margin: '0 auto' }}>

        {/* COMPARE VIEW */}
        {view === 'compare' && !displayData && (
          <>
            {/* Metadata inputs */}
            <div style={{ display: 'grid', gridTemplateColumns: '1fr 1fr', gap: 20, marginBottom: 32 }}>
              <div>
                <label className="mono" style={{ fontSize: 10, letterSpacing: '0.15em', textTransform: 'uppercase', color: '#666', display: 'block', marginBottom: 6 }}>
                  SKU / Product Code *
                </label>
                <input
                  className="input-field"
                  value={sku}
                  onChange={(e) => setSku(e.target.value)}
                  placeholder="e.g. CHB-WATER-500ML-V2"
                />
              </div>
              <div>
                <label className="mono" style={{ fontSize: 10, letterSpacing: '0.15em', textTransform: 'uppercase', color: '#666', display: 'block', marginBottom: 6 }}>
                  Your Name
                </label>
                <input
                  className="input-field"
                  value={userName}
                  onChange={(e) => setUserName(e.target.value)}
                  placeholder="Reviewer name"
                />
              </div>
            </div>

            {/* Upload slots */}
            <div style={{ display: 'grid', gridTemplateColumns: '1fr 1fr', gap: 20, marginBottom: 32 }}>
              {['A', 'B'].map((slot) => {
                const file = slot === 'A' ? fileA : fileB;
                const url = slot === 'A' ? imageAUrl : imageBUrl;
                const isImage = file && file.type.startsWith('image/');
                return (
                  <label key={slot} className={`upload-slot ${file ? 'filled' : ''}`}>
                    <input
                      type="file"
                      accept="image/*,application/pdf"
                      style={{ display: 'none' }}
                      onChange={(e) => handleFileUpload(e.target.files[0], slot)}
                    />
                    {!file ? (
                      <>
                        <Upload size={32} strokeWidth={1.5} style={{ marginBottom: 12 }} />
                        <div className="display" style={{ fontSize: 22, fontWeight: 600, marginBottom: 4 }}>
                          Version {slot}
                        </div>
                        <div className="mono" style={{ fontSize: 11, color: '#666', letterSpacing: '0.05em' }}>
                          {slot === 'A' ? 'ORIGINAL / PREVIOUS' : 'NEW / REVISED'}
                        </div>
                        <div className="mono" style={{ fontSize: 10, color: '#999', marginTop: 12 }}>
                          PNG · JPG · PDF
                        </div>
                      </>
                    ) : (
                      <div style={{ width: '100%' }}>
                        {isImage ? (
                          <img src={url} alt={`Version ${slot}`} style={{ width: '100%', maxHeight: 320, objectFit: 'contain', display: 'block' }} />
                        ) : (
                          <div style={{ padding: 40, textAlign: 'center', background: '#F0EFE8' }}>
                            <FileText size={48} strokeWidth={1.5} style={{ marginBottom: 8 }} />
                            <div className="mono" style={{ fontSize: 12 }}>{file.name}</div>
                          </div>
                        )}
                        <div className="mono" style={{ fontSize: 10, color: '#666', marginTop: 8, textAlign: 'left' }}>
                          V{slot} · {file.name} · {(file.size / 1024).toFixed(0)}KB
                        </div>
                      </div>
                    )}
                  </label>
                );
              })}
            </div>

            {error && (
              <div style={{ padding: 16, background: '#FEE2E2', border: '1.5px solid #DC2626', marginBottom: 20, display: 'flex', gap: 12, alignItems: 'flex-start' }}>
                <AlertCircle size={18} color="#DC2626" style={{ flexShrink: 0, marginTop: 2 }} />
                <div style={{ fontSize: 13, color: '#991B1B' }}>{error}</div>
              </div>
            )}

            <div style={{ display: 'flex', gap: 12, justifyContent: 'flex-end' }}>
              <button className="btn btn-secondary" onClick={reset} disabled={analyzing}>
                Clear
              </button>
              <button className="btn" onClick={runAnalysis} disabled={analyzing || !fileA || !fileB || !sku.trim()}>
                {analyzing ? (
                  <span style={{ display: 'flex', gap: 8, alignItems: 'center' }}>
                    <Loader2 size={14} className="animate-spin" style={{ animation: 'spin 1s linear infinite' }} />
                    Analyzing…
                  </span>
                ) : 'Run Comparison →'}
              </button>
            </div>
            <style>{`@keyframes spin { from{transform:rotate(0)} to{transform:rotate(360deg)} }`}</style>
          </>
        )}

        {/* RESULTS VIEW */}
        {displayData && (
          <>
            <div style={{ marginBottom: 24, display: 'flex', justifyContent: 'space-between', alignItems: 'flex-end', borderBottom: '1.5px solid #1A1A1A', paddingBottom: 16 }}>
              <div>
                <div className="mono" style={{ fontSize: 10, letterSpacing: '0.15em', color: '#666', marginBottom: 6 }}>
                  REPORT · {displayData.sku || sku} {selectedHistory && `· ${selectedHistory.dateStr}`}
                </div>
                <div className="display" style={{ fontSize: 32, fontWeight: 800, lineHeight: 1.1, marginBottom: 8 }}>
                  {displayData.totalChanges === 0 ? 'No changes detected' : `${displayData.totalChanges} change${displayData.totalChanges > 1 ? 's' : ''} flagged`}
                </div>
                <div style={{ fontSize: 14, color: '#444', maxWidth: 600 }}>
                  {displayData.summary}
                </div>
              </div>
              <button className="btn btn-secondary" onClick={() => { reset(); setSelectedHistory(null); setView('compare'); }}>
                New Check
              </button>
            </div>

            <div style={{ display: 'grid', gridTemplateColumns: '1fr 360px', gap: 24 }}>
              {/* Side-by-side annotated view */}
              <div style={{ display: 'grid', gridTemplateColumns: '1fr 1fr', gap: 12 }}>
                {['A', 'B'].map((slot) => (
                  <div key={slot}>
                    <div className="mono" style={{ fontSize: 10, letterSpacing: '0.15em', color: '#666', marginBottom: 8 }}>
                      VERSION {slot} {slot === 'A' ? '(ORIGINAL)' : '(REVISED)'}
                    </div>
                    <AnnotatedImage
                      imageUrl={slot === 'A' ? displayData.imageAUrl : displayData.imageBUrl}
                      changes={displayData.changes || []}
                      locationKey={slot === 'A' ? 'locationA' : 'locationB'}
                      hoveredChange={hoveredChange}
                      severityColor={severityColor}
                    />
                  </div>
                ))}
              </div>

              {/* Changes panel */}
              <div>
                <div className="mono" style={{ fontSize: 10, letterSpacing: '0.15em', color: '#666', marginBottom: 12 }}>
                  CHANGES DETECTED
                </div>
                <div style={{ maxHeight: 'calc(100vh - 240px)', overflowY: 'auto', paddingRight: 4 }}>
                  {(displayData.changes || []).length === 0 ? (
                    <div style={{ padding: 20, textAlign: 'center', border: '1.5px solid #1A1A1A', background: '#E0F2E9' }}>
                      <CheckCircle2 size={32} style={{ marginBottom: 8 }} />
                      <div className="display" style={{ fontSize: 18, fontWeight: 600 }}>All clear</div>
                      <div style={{ fontSize: 12, color: '#444', marginTop: 4 }}>No differences detected between the two versions.</div>
                    </div>
                  ) : (
                    (displayData.changes || []).map((change, i) => (
                      <div
                        key={i}
                        className={`change-card ${hoveredChange === i ? 'active' : ''}`}
                        onMouseEnter={() => setHoveredChange(i)}
                        onMouseLeave={() => setHoveredChange(null)}
                      >
                        <div style={{ display: 'flex', justifyContent: 'space-between', marginBottom: 6, gap: 8 }}>
                          <span className="mono" style={{ fontSize: 9, letterSpacing: '0.1em', padding: '3px 6px', background: severityColor(change.severity), color: 'white' }}>
                            {change.severity}
                          </span>
                          <span className="mono" style={{ fontSize: 9, letterSpacing: '0.1em', opacity: 0.7 }}>
                            {categoryLabel(change.category)} · #{i + 1}
                          </span>
                        </div>
                        <div style={{ fontSize: 13, lineHeight: 1.4, marginBottom: 8 }}>
                          {change.description}
                        </div>
                        {change.oldValue && change.newValue && (
                          <div className="mono" style={{ fontSize: 10, opacity: 0.85, lineHeight: 1.6 }}>
                            <div>A: {change.oldValue}</div>
                            <div>B: {change.newValue}</div>
                          </div>
                        )}
                      </div>
                    ))
                  )}
                </div>
              </div>
            </div>
          </>
        )}

        {/* HISTORY VIEW */}
        {view === 'history' && !displayData && (
          <div>
            <div className="display" style={{ fontSize: 28, fontWeight: 800, marginBottom: 4 }}>
              Version history
            </div>
            <div className="mono" style={{ fontSize: 11, color: '#666', letterSpacing: '0.05em', marginBottom: 24 }}>
              ORGANIZED BY SKU · {history.length} RECORDS
            </div>

            {history.length === 0 ? (
              <div style={{ padding: 60, textAlign: 'center', border: '1.5px dashed #1A1A1A' }}>
                <Clock size={32} strokeWidth={1.5} style={{ marginBottom: 12, opacity: 0.5 }} />
                <div style={{ fontSize: 14, color: '#666' }}>No comparisons yet. Run your first check.</div>
              </div>
            ) : (
              <div style={{ border: '1.5px solid #1A1A1A' }}>
                {Object.entries(
                  history.reduce((acc, r) => {
                    (acc[r.sku] = acc[r.sku] || []).push(r);
                    return acc;
                  }, {})
                ).map(([skuKey, records]) => (
                  <div key={skuKey} style={{ borderBottom: '1px solid #1A1A1A' }}>
                    <div style={{ padding: '12px 16px', background: '#1A1A1A', color: '#FAFAF7', display: 'flex', justifyContent: 'space-between' }}>
                      <span className="mono" style={{ fontSize: 12, fontWeight: 600, letterSpacing: '0.05em' }}>{skuKey}</span>
                      <span className="mono" style={{ fontSize: 11, opacity: 0.7 }}>{records.length} version{records.length > 1 ? 's' : ''}</span>
                    </div>
                    {records.map((r) => (
                      <div key={r.id} style={{ padding: '14px 16px', display: 'flex', justifyContent: 'space-between', alignItems: 'center', borderBottom: '1px solid #E5E4DD', cursor: 'pointer' }}
                        onClick={() => { setSelectedHistory(r); setView('compare'); }}>
                        <div>
                          <div style={{ fontSize: 14, marginBottom: 4 }}>{r.summary}</div>
                          <div className="mono" style={{ fontSize: 10, color: '#666', display: 'flex', gap: 14 }}>
                            <span>{r.dateStr}</span>
                            <span>· {r.user}</span>
                            <span>· {r.totalChanges} change{r.totalChanges !== 1 ? 's' : ''}</span>
                          </div>
                        </div>
                        <div style={{ display: 'flex', gap: 8, alignItems: 'center' }}>
                          <button className="btn btn-secondary" style={{ padding: '6px 10px', fontSize: 10 }} onClick={(e) => { e.stopPropagation(); deleteRecord(r.id); }}>
                            <Trash2 size={12} />
                          </button>
                          <ChevronRight size={18} />
                        </div>
                      </div>
                    ))}
                  </div>
                ))}
              </div>
            )}
          </div>
        )}
      </main>

      <footer style={{ padding: '24px 40px', borderTop: '1.5px solid #1A1A1A', marginTop: 60 }}>
        <div className="mono" style={{ fontSize: 10, letterSpacing: '0.1em', color: '#666', textAlign: 'center' }}>
          V1 PROTOTYPE · AI-POWERED VISION ANALYSIS · PROCEEDS IN SECONDS, NOT HOURS
        </div>
      </footer>
    </div>
  );
}

// Component that renders an image with annotation overlays
function AnnotatedImage({ imageUrl, changes, locationKey, hoveredChange, severityColor }) {
  const [imgDims, setImgDims] = useState({ width: 0, height: 0 });
  const containerRef = useRef(null);
  const [containerWidth, setContainerWidth] = useState(0);

  useEffect(() => {
    if (containerRef.current) {
      setContainerWidth(containerRef.current.offsetWidth);
    }
    const handleResize = () => {
      if (containerRef.current) setContainerWidth(containerRef.current.offsetWidth);
    };
    window.addEventListener('resize', handleResize);
    return () => window.removeEventListener('resize', handleResize);
  }, []);

  const isPdf = imageUrl && imageUrl.startsWith('data:application/pdf');

  return (
    <div ref={containerRef} style={{ position: 'relative', border: '1.5px solid #1A1A1A', background: 'white', minHeight: 200 }}>
      {isPdf ? (
        <div style={{ padding: 40, textAlign: 'center' }}>
          <FileText size={48} strokeWidth={1.2} style={{ marginBottom: 8 }} />
          <div style={{ fontSize: 12, color: '#666' }}>PDF preview not rendered in browser.<br />Analysis still completed on file content.</div>
        </div>
      ) : (
        <>
          <img
            src={imageUrl}
            alt=""
            style={{ width: '100%', display: 'block' }}
            onLoad={(e) => setImgDims({ width: e.target.naturalWidth, height: e.target.naturalHeight })}
          />
          <svg
            style={{ position: 'absolute', top: 0, left: 0, width: '100%', height: '100%', pointerEvents: 'none' }}
            viewBox="0 0 100 100"
            preserveAspectRatio="none"
          >
            {changes.map((change, i) => {
              const loc = change[locationKey];
              if (!loc) return null;
              const isHovered = hoveredChange === i;
              const color = severityColor(change.severity);
              const cx = loc.x + loc.width / 2;
              const cy = loc.y + loc.height / 2;
              const rx = Math.max(loc.width / 2, 2);
              const ry = Math.max(loc.height / 2, 2);
              return (
                <g key={i} style={{ transition: 'all 0.2s' }}>
                  <ellipse
                    cx={cx}
                    cy={cy}
                    rx={rx}
                    ry={ry}
                    fill="none"
                    stroke={color}
                    strokeWidth={isHovered ? 0.6 : 0.35}
                    opacity={isHovered ? 1 : 0.75}
                    vectorEffect="non-scaling-stroke"
                    style={{ filter: isHovered ? `drop-shadow(0 0 3px ${color})` : 'none' }}
                  />
                  <circle
                    cx={loc.x + loc.width + 1.5}
                    cy={loc.y - 1}
                    r={1.8}
                    fill={color}
                    stroke="white"
                    strokeWidth={0.3}
                    vectorEffect="non-scaling-stroke"
                  />
                  <text
                    x={loc.x + loc.width + 1.5}
                    y={loc.y - 0.4}
                    fontSize={2}
                    fill="white"
                    textAnchor="middle"
                    fontFamily="JetBrains Mono, monospace"
                    fontWeight={700}
                  >
                    {i + 1}
                  </text>
                </g>
              );
            })}
          </svg>
        </>
      )}
    </div>
  );
}
