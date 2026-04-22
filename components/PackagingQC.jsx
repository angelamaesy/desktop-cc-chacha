"use client";

import { useEffect, useRef, useState } from "react";
import {
  AlertCircle,
  CheckCircle2,
  ChevronRight,
  Clock,
  FileText,
  Loader2,
  Trash2,
  Upload
} from "lucide-react";

const HISTORY_KEY = "chacha:qc-history";
const MAX_TOTAL_UPLOAD_BYTES = 3 * 1024 * 1024;
const MAX_IMAGE_DIMENSION = 2200;
const TARGET_IMAGE_BYTES = 1.4 * 1024 * 1024;
const DIFF_SAMPLE_MAX_DIMENSION = 900;
const DIFF_GRID_SIZE = 24;
const DIFF_BLOCK_THRESHOLD = 28;
const MAX_CROP_HINTS = 4;
const CROP_PADDING_RATIO = 0.08;
const MAX_CROP_DIMENSION = 900;

function readHistory() {
  if (typeof window === "undefined") return [];

  try {
    const raw = window.localStorage.getItem(HISTORY_KEY);
    if (!raw) return [];

    const parsed = JSON.parse(raw);
    return Array.isArray(parsed) ? parsed : [];
  } catch {
    return [];
  }
}

function writeHistory(records) {
  if (typeof window === "undefined") return;
  window.localStorage.setItem(HISTORY_KEY, JSON.stringify(records));
}

function categoryLabel(category) {
  const map = {
    TEXT: "Text",
    MISSING_ADDED: "Missing/Added",
    POSITION: "Position",
    COLOR: "Color",
    FONT: "Font"
  };

  return map[category] || category;
}

function severityColor(severity) {
  if (severity === "HIGH") return "#DC2626";
  if (severity === "MEDIUM") return "#EA580C";
  return "#CA8A04";
}

function formatFileSize(bytes) {
  return `${(bytes / (1024 * 1024)).toFixed(1)} MB`;
}

function messageFromApiFailure(responseText, fallbackMessage) {
  const lowered = responseText.toLowerCase();

  if (
    lowered.includes("request entity too large") ||
    lowered.includes("payload too large") ||
    lowered.includes("body exceeded")
  ) {
    return "These two files are too large for the current web app upload limit. Please export smaller PNG/JPG files and try again.";
  }

  return fallbackMessage;
}

function normalizeResult(result) {
  const summary =
    typeof result?.summary === "string" ? result.summary : "Comparison complete.";
  const changes = Array.isArray(result?.changes) ? result.changes : [];
  const totalChanges =
    typeof result?.totalChanges === "number" ? result.totalChanges : changes.length;

  return {
    summary,
    changes,
    totalChanges
  };
}

async function fileToDataUrl(file) {
  return await new Promise((resolve, reject) => {
    const reader = new FileReader();
    reader.onload = () => resolve(reader.result);
    reader.onerror = reject;
    reader.readAsDataURL(file);
  });
}

async function loadImageElement(file) {
  const dataUrl = await fileToDataUrl(file);

  return await new Promise((resolve, reject) => {
    const image = new Image();
    image.onload = () => resolve(image);
    image.onerror = () => reject(new Error("Could not read the uploaded image."));
    image.src = dataUrl;
  });
}

async function loadImageFromUrl(dataUrl) {
  return await new Promise((resolve, reject) => {
    const image = new Image();
    image.onload = () => resolve(image);
    image.onerror = () => reject(new Error("Could not read the uploaded image."));
    image.src = dataUrl;
  });
}

function scaledDimensions(width, height, maxDimension) {
  const largestSide = Math.max(width, height);

  if (largestSide <= maxDimension) {
    return { width, height };
  }

  const scale = maxDimension / largestSide;
  return {
    width: Math.max(1, Math.round(width * scale)),
    height: Math.max(1, Math.round(height * scale))
  };
}

function averageColorDifference(dataA, dataB, width, x0, y0, x1, y1) {
  let total = 0;
  let count = 0;

  for (let y = y0; y < y1; y += 1) {
    for (let x = x0; x < x1; x += 1) {
      const index = (y * width + x) * 4;
      total += Math.abs(dataA[index] - dataB[index]);
      total += Math.abs(dataA[index + 1] - dataB[index + 1]);
      total += Math.abs(dataA[index + 2] - dataB[index + 2]);
      count += 3;
    }
  }

  return count > 0 ? total / count : 0;
}

function mergeAdjacentDiffBlocks(blocks) {
  const visited = new Set();
  const regions = [];
  const keyFor = (block) => `${block.row}:${block.col}`;
  const blockMap = new Map(blocks.map((block) => [keyFor(block), block]));

  for (const block of blocks) {
    const blockKey = keyFor(block);
    if (visited.has(blockKey)) continue;

    const stack = [block];
    visited.add(blockKey);

    let minRow = block.row;
    let maxRow = block.row;
    let minCol = block.col;
    let maxCol = block.col;
    let maxDiff = block.diff;

    while (stack.length > 0) {
      const current = stack.pop();
      minRow = Math.min(minRow, current.row);
      maxRow = Math.max(maxRow, current.row);
      minCol = Math.min(minCol, current.col);
      maxCol = Math.max(maxCol, current.col);
      maxDiff = Math.max(maxDiff, current.diff);

      const neighbors = [
        [current.row - 1, current.col],
        [current.row + 1, current.col],
        [current.row, current.col - 1],
        [current.row, current.col + 1]
      ];

      for (const [row, col] of neighbors) {
        const neighborKey = `${row}:${col}`;
        const neighbor = blockMap.get(neighborKey);
        if (neighbor && !visited.has(neighborKey)) {
          visited.add(neighborKey);
          stack.push(neighbor);
        }
      }
    }

    regions.push({
      minRow,
      maxRow,
      minCol,
      maxCol,
      intensity: maxDiff
    });
  }

  return regions;
}

async function detectImageDiffRegions(imageAUrl, imageBUrl) {
  const [imageA, imageB] = await Promise.all([
    loadImageFromUrl(imageAUrl),
    loadImageFromUrl(imageBUrl)
  ]);

  const sampleWidth = Math.max(
    1,
    Math.min(imageA.width, imageB.width, DIFF_SAMPLE_MAX_DIMENSION)
  );
  const sampleHeight = Math.max(
    1,
    Math.round(
      Math.min(imageA.height, imageB.height) *
        (sampleWidth / Math.min(imageA.width, imageB.width))
    )
  );

  const canvasA = document.createElement("canvas");
  const canvasB = document.createElement("canvas");
  canvasA.width = sampleWidth;
  canvasA.height = sampleHeight;
  canvasB.width = sampleWidth;
  canvasB.height = sampleHeight;

  const contextA = canvasA.getContext("2d", { willReadFrequently: true });
  const contextB = canvasB.getContext("2d", { willReadFrequently: true });
  if (!contextA || !contextB) {
    throw new Error("Could not prepare the image comparison.");
  }

  contextA.drawImage(imageA, 0, 0, sampleWidth, sampleHeight);
  contextB.drawImage(imageB, 0, 0, sampleWidth, sampleHeight);

  const dataA = contextA.getImageData(0, 0, sampleWidth, sampleHeight).data;
  const dataB = contextB.getImageData(0, 0, sampleWidth, sampleHeight).data;
  const blockWidth = Math.max(1, Math.floor(sampleWidth / DIFF_GRID_SIZE));
  const blockHeight = Math.max(1, Math.floor(sampleHeight / DIFF_GRID_SIZE));
  const changedBlocks = [];

  for (let row = 0; row < DIFF_GRID_SIZE; row += 1) {
    for (let col = 0; col < DIFF_GRID_SIZE; col += 1) {
      const x0 = col * blockWidth;
      const y0 = row * blockHeight;
      const x1 = col === DIFF_GRID_SIZE - 1 ? sampleWidth : Math.min(sampleWidth, x0 + blockWidth);
      const y1 = row === DIFF_GRID_SIZE - 1 ? sampleHeight : Math.min(sampleHeight, y0 + blockHeight);
      const diff = averageColorDifference(dataA, dataB, sampleWidth, x0, y0, x1, y1);

      if (diff >= DIFF_BLOCK_THRESHOLD) {
        changedBlocks.push({ row, col, diff });
      }
    }
  }

  const rawRegions = mergeAdjacentDiffBlocks(changedBlocks)
    .sort((a, b) => b.intensity - a.intensity)
    .slice(0, 8);

  return rawRegions.map((region, index) => {
    const x = (region.minCol / DIFF_GRID_SIZE) * 100;
    const y = (region.minRow / DIFF_GRID_SIZE) * 100;
    const width = ((region.maxCol - region.minCol + 1) / DIFF_GRID_SIZE) * 100;
    const height = ((region.maxRow - region.minRow + 1) / DIFF_GRID_SIZE) * 100;

    return {
      id: `diff_${index + 1}`,
      x: Number(x.toFixed(1)),
      y: Number(y.toFixed(1)),
      width: Number(width.toFixed(1)),
      height: Number(height.toFixed(1)),
      intensity: Number(region.intensity.toFixed(1))
    };
  });
}

function clamp(value, min, max) {
  return Math.min(max, Math.max(min, value));
}

async function canvasToDataUrl(canvas, type = "image/jpeg", quality = 0.92) {
  const blob = await new Promise((resolve) => {
    canvas.toBlob(resolve, type, quality);
  });

  if (!blob) {
    throw new Error("Could not prepare the crop preview.");
  }

  return await fileToDataUrl(new File([blob], "crop.jpg", { type }));
}

async function createCropPairHints(imageAUrl, imageBUrl, diffHints) {
  if (!Array.isArray(diffHints) || diffHints.length === 0) {
    return [];
  }

  const [imageA, imageB] = await Promise.all([
    loadImageFromUrl(imageAUrl),
    loadImageFromUrl(imageBUrl)
  ]);

  const cropTargets = diffHints.slice(0, MAX_CROP_HINTS);

  return await Promise.all(
    cropTargets.map(async (hint, index) => {
      const cropX = clamp(hint.x - CROP_PADDING_RATIO * 100, 0, 100);
      const cropY = clamp(hint.y - CROP_PADDING_RATIO * 100, 0, 100);
      const cropWidth = clamp(hint.width + CROP_PADDING_RATIO * 200, 4, 100 - cropX);
      const cropHeight = clamp(hint.height + CROP_PADDING_RATIO * 200, 4, 100 - cropY);

      const cropImage = async (image) => {
        const sx = Math.round((cropX / 100) * image.width);
        const sy = Math.round((cropY / 100) * image.height);
        const sw = Math.max(1, Math.round((cropWidth / 100) * image.width));
        const sh = Math.max(1, Math.round((cropHeight / 100) * image.height));
        const { width, height } = scaledDimensions(sw, sh, MAX_CROP_DIMENSION);

        const canvas = document.createElement("canvas");
        canvas.width = width;
        canvas.height = height;
        const context = canvas.getContext("2d");
        if (!context) {
          throw new Error("Could not prepare the crop comparison.");
        }

        context.drawImage(image, sx, sy, sw, sh, 0, 0, width, height);
        return await canvasToDataUrl(canvas);
      };

      return {
        id: hint.id || `crop_${index + 1}`,
        intensity: hint.intensity,
        location: {
          x: Number(cropX.toFixed(1)),
          y: Number(cropY.toFixed(1)),
          width: Number(cropWidth.toFixed(1)),
          height: Number(cropHeight.toFixed(1))
        },
        versionADataUrl: await cropImage(imageA),
        versionBDataUrl: await cropImage(imageB)
      };
    })
  );
}

async function canvasToFile(canvas, name, type, quality) {
  const blob = await new Promise((resolve) => {
    canvas.toBlob(resolve, type, quality);
  });

  if (!blob) {
    throw new Error("Could not prepare the uploaded image.");
  }

  return new File([blob], name, { type, lastModified: Date.now() });
}

async function compressImageIfNeeded(file) {
  if (!file.type.startsWith("image/")) {
    return file;
  }

  const image = await loadImageElement(file);
  const { width, height } = scaledDimensions(
    image.width,
    image.height,
    MAX_IMAGE_DIMENSION
  );

  const canvas = document.createElement("canvas");
  canvas.width = width;
  canvas.height = height;

  const context = canvas.getContext("2d");
  if (!context) {
    throw new Error("Could not prepare the uploaded image.");
  }

  context.drawImage(image, 0, 0, width, height);

  if (file.size <= TARGET_IMAGE_BYTES && width === image.width && height === image.height) {
    return file;
  }

  const baseName = file.name.replace(/\.[^.]+$/, "");
  const shouldPreferPng = file.type === "image/png";

  if (shouldPreferPng) {
    const pngFile = await canvasToFile(
      canvas,
      `${baseName || "upload"}.png`,
      "image/png"
    );

    if (pngFile.size <= TARGET_IMAGE_BYTES || pngFile.size < file.size) {
      return pngFile;
    }
  }

  let quality = 0.92;
  let compressedFile = await canvasToFile(
    canvas,
    `${baseName || "upload"}.jpg`,
    "image/jpeg",
    quality
  );

  while (compressedFile.size > TARGET_IMAGE_BYTES && quality > 0.55) {
    quality -= 0.08;
    compressedFile = await canvasToFile(
      canvas,
      `${baseName || "upload"}.jpg`,
      "image/jpeg",
      quality
    );
  }

  return compressedFile.size < file.size ? compressedFile : file;
}

export default function PackagingQC() {
  const [view, setView] = useState("compare");
  const [fileA, setFileA] = useState(null);
  const [fileB, setFileB] = useState(null);
  const [imageAUrl, setImageAUrl] = useState(null);
  const [imageBUrl, setImageBUrl] = useState(null);
  const [sku, setSku] = useState("");
  const [userName, setUserName] = useState("");
  const [analyzing, setAnalyzing] = useState(false);
  const [results, setResults] = useState(null);
  const [error, setError] = useState(null);
  const [history, setHistory] = useState([]);
  const [selectedHistory, setSelectedHistory] = useState(null);
  const [hoveredChange, setHoveredChange] = useState(null);
  const [diffHints, setDiffHints] = useState([]);

  useEffect(() => {
    setHistory(readHistory().sort((a, b) => b.timestamp - a.timestamp));
  }, []);

  const handleFileUpload = async (file, slot) => {
    if (!file) return;

    const preparedFile = await compressImageIfNeeded(file);
    const dataUrl = await fileToDataUrl(preparedFile);

    if (slot === "A") {
      setFileA(preparedFile);
      setImageAUrl(dataUrl);
    } else {
      setFileB(preparedFile);
      setImageBUrl(dataUrl);
    }

    setResults(null);
    setError(null);
    setSelectedHistory(null);
    setDiffHints([]);
  };

  const reset = () => {
    setFileA(null);
    setFileB(null);
    setImageAUrl(null);
    setImageBUrl(null);
    setResults(null);
    setError(null);
    setSku("");
    setUserName("");
    setHoveredChange(null);
    setSelectedHistory(null);
    setDiffHints([]);
  };

  const runAnalysis = async () => {
    if (!fileA || !fileB || !imageAUrl || !imageBUrl) {
      setError("Please upload both versions.");
      return;
    }

    if (!sku.trim()) {
      setError("Please enter an SKU or product code.");
      return;
    }

    const totalUploadBytes = fileA.size + fileB.size;
    if (totalUploadBytes > MAX_TOTAL_UPLOAD_BYTES) {
      setError(
        `These files are too large for the current version of the site (${formatFileSize(totalUploadBytes)} total). Please try smaller PNG or JPG exports.`
      );
      return;
    }

    setAnalyzing(true);
    setError(null);
    setResults(null);

    try {
      const diffHints =
        fileA.type.startsWith("image/") && fileB.type.startsWith("image/")
          ? await detectImageDiffRegions(imageAUrl, imageBUrl)
          : [];
      const cropHints =
        fileA.type.startsWith("image/") && fileB.type.startsWith("image/")
          ? await createCropPairHints(imageAUrl, imageBUrl, diffHints)
          : [];
      setDiffHints(diffHints);

      const response = await fetch("/api/compare", {
        method: "POST",
        headers: {
          "Content-Type": "application/json"
        },
        body: JSON.stringify({
          versionA: {
            name: fileA.name,
            type: fileA.type,
            dataUrl: imageAUrl
          },
          versionB: {
            name: fileB.name,
            type: fileB.type,
            dataUrl: imageBUrl
          },
          diffHints,
          cropHints
        })
      });

      const responseText = await response.text();
      let payload = null;

      try {
        payload = responseText ? JSON.parse(responseText) : null;
      } catch {
        payload = null;
      }

      if (!response.ok) {
        throw new Error(
          messageFromApiFailure(
            responseText,
            payload?.error || "Comparison failed."
          )
        );
      }

      if (!payload) {
        throw new Error("The server returned an unreadable response.");
      }

      const parsed = normalizeResult(payload);
      setResults(parsed);

      const nextHistory = [
        {
          id: `qc_${Date.now()}`,
          sku: sku.trim().toUpperCase(),
          user: userName.trim() || "Anonymous",
          timestamp: Date.now(),
          dateStr: new Date().toLocaleString(),
          fileAName: fileA.name,
          fileBName: fileB.name,
          imageAUrl,
          imageBUrl,
          diffHints,
          summary: parsed.summary,
          totalChanges: parsed.totalChanges,
          changes: parsed.changes
        },
        ...readHistory()
      ].sort((a, b) => b.timestamp - a.timestamp);

      writeHistory(nextHistory);
      setHistory(nextHistory);
    } catch (analysisError) {
      setError(
        `Analysis failed: ${analysisError.message}. If this keeps happening, try PNG or JPG files and smaller uploads.`
      );
    } finally {
      setAnalyzing(false);
    }
  };

  const deleteRecord = (id) => {
    const nextHistory = readHistory().filter((record) => record.id !== id);
    writeHistory(nextHistory);
    setHistory(nextHistory);

    if (selectedHistory?.id === id) {
      setSelectedHistory(null);
    }
  };

  const displayData =
    selectedHistory ||
    (results
      ? {
          imageAUrl,
          imageBUrl,
          changes: results.changes,
          summary: results.summary,
          totalChanges: results.totalChanges,
          diffHints,
          sku,
          fileAName: fileA?.name,
          fileBName: fileB?.name
        }
      : null);

  return (
    <div className="qc-shell">
      <header className="qc-header">
        <div>
          <div className="qc-kicker">25S</div>
          <div className="qc-title">ChaCha Spot the Difference</div>
        </div>
        <div className="qc-tabs">
          <button
            className={`qc-tab ${view === "compare" ? "active" : ""}`}
            onClick={() => {
              setView("compare");
              setSelectedHistory(null);
            }}
          >
            New Check
          </button>
          <button
            className={`qc-tab ${view === "history" ? "active" : ""}`}
            onClick={() => setView("history")}
          >
            History [{history.length}]
          </button>
        </div>
      </header>

      <main className="qc-main">
        {view === "compare" && !displayData && (
          <>
            <section className="qc-intro-card">
              <div>
                <div className="qc-card-kicker">VERCEL-READY MVP</div>
                <h1>Fast packaging checks for version reviews.</h1>
                <p>
                  Upload two artwork files, let Claude spot the differences, and
                  keep a simple browser-side history while we get the first site live.
                </p>
              </div>
              <div className="qc-intro-note">
                <span>Accepts PNG, JPG, and PDF</span>
                <span>Secure server route for AI calls</span>
                <span>History saved in this browser</span>
              </div>
            </section>

            <div className="qc-input-grid">
              <div>
                <label className="qc-label">SKU / Product Code *</label>
                <input
                  className="qc-input"
                  value={sku}
                  onChange={(event) => setSku(event.target.value)}
                  placeholder="e.g. CHB-WATER-500ML-V2"
                />
              </div>
              <div>
                <label className="qc-label">Your Name</label>
                <input
                  className="qc-input"
                  value={userName}
                  onChange={(event) => setUserName(event.target.value)}
                  placeholder="Reviewer name"
                />
              </div>
            </div>

            <div className="qc-upload-grid">
              {["A", "B"].map((slot) => {
                const file = slot === "A" ? fileA : fileB;
                const url = slot === "A" ? imageAUrl : imageBUrl;
                const isImage = file && file.type.startsWith("image/");

                return (
                  <label
                    key={slot}
                    className={`qc-upload-slot ${file ? "filled" : ""}`}
                  >
                    <input
                      type="file"
                      accept="image/*,application/pdf"
                      className="qc-hidden-input"
                      onChange={(event) =>
                        handleFileUpload(event.target.files?.[0], slot)
                      }
                    />
                    {!file ? (
                      <>
                        <Upload size={34} strokeWidth={1.5} />
                        <div className="qc-upload-title">Version {slot}</div>
                        <div className="qc-upload-subtitle">
                          {slot === "A" ? "ORIGINAL / PREVIOUS" : "NEW / REVISED"}
                        </div>
                        <div className="qc-upload-meta">PNG · JPG · PDF</div>
                      </>
                    ) : (
                      <div className="qc-upload-preview">
                        {isImage ? (
                          <img
                            src={url}
                            alt={`Version ${slot}`}
                            className="qc-preview-image"
                          />
                        ) : (
                          <div className="qc-pdf-card">
                            <FileText size={46} strokeWidth={1.4} />
                            <div className="qc-pdf-name">{file.name}</div>
                          </div>
                        )}
                        <div className="qc-upload-filemeta">
                          V{slot} · {file.name} · {(file.size / 1024).toFixed(0)}KB
                        </div>
                      </div>
                    )}
                  </label>
                );
              })}
            </div>

            {error && (
              <div className="qc-error">
                <AlertCircle size={18} />
                <div>{error}</div>
              </div>
            )}

            <div className="qc-actions">
              <button
                className="qc-button qc-button-secondary"
                onClick={reset}
                disabled={analyzing}
              >
                Clear
              </button>
              <button
                className="qc-button"
                onClick={runAnalysis}
                disabled={analyzing || !fileA || !fileB || !sku.trim()}
              >
                {analyzing ? (
                  <span className="qc-button-loading">
                    <Loader2 size={14} className="qc-spin" />
                    Analyzing...
                  </span>
                ) : (
                  "Run Comparison ->"
                )}
              </button>
            </div>
          </>
        )}

        {displayData && (
          <>
            <div className="qc-report-header">
              <div>
                <div className="qc-label">
                  REPORT · {displayData.sku || sku}
                  {selectedHistory ? ` · ${selectedHistory.dateStr}` : ""}
                </div>
                <div className="qc-report-title">
                  {displayData.totalChanges === 0
                    ? "No changes detected"
                    : `${displayData.totalChanges} change${
                        displayData.totalChanges > 1 ? "s" : ""
                      } flagged`}
                </div>
                <div className="qc-report-summary">{displayData.summary}</div>
              </div>
              <button
                className="qc-button qc-button-secondary"
                onClick={() => {
                  reset();
                  setView("compare");
                }}
              >
                New Check
              </button>
            </div>

            <div className="qc-results-grid">
              <div className="qc-images-grid">
                {["A", "B"].map((slot) => (
                  <div key={slot}>
                    <div className="qc-label">
                      VERSION {slot} {slot === "A" ? "(ORIGINAL)" : "(REVISED)"}
                    </div>
                    <AnnotatedImage
                      imageUrl={
                        slot === "A" ? displayData.imageAUrl : displayData.imageBUrl
                      }
                      changes={displayData.changes || []}
                      diffHints={displayData.diffHints || []}
                      locationKey={slot === "A" ? "locationA" : "locationB"}
                      hoveredChange={hoveredChange}
                    />
                  </div>
                ))}
              </div>
            </div>

            <div className="qc-differences-section">
              <div className="qc-label qc-label-spaced">NUMBERED DIFFERENCES</div>
              <div className="qc-changes-panel">
                {(displayData.changes || []).length === 0 ? (
                  <div className="qc-clear-card">
                    <CheckCircle2 size={34} />
                    <div className="qc-clear-title">All clear</div>
                    <div className="qc-clear-copy">
                      No differences detected between the two versions.
                    </div>
                  </div>
                ) : (
                  (displayData.changes || []).map((change, index) => (
                    <div
                      key={`${change.category}-${index}`}
                      className={`qc-change-card ${
                        hoveredChange === index ? "active" : ""
                      }`}
                      onMouseEnter={() => setHoveredChange(index)}
                      onMouseLeave={() => setHoveredChange(null)}
                    >
                      <div className="qc-change-number">#{index + 1}</div>
                      <div className="qc-change-card-body">
                        <div className="qc-change-card-top">
                          <span
                            className="qc-severity-chip"
                            style={{
                              background: severityColor(change.severity)
                            }}
                          >
                            {change.severity}
                          </span>
                          <span className="qc-chip-copy">
                            {categoryLabel(change.category)}
                          </span>
                        </div>
                        <div className="qc-change-description">
                          {change.description}
                        </div>
                        {change.oldValue && change.newValue && (
                          <div className="qc-value-block">
                            <div>A: {change.oldValue}</div>
                            <div>B: {change.newValue}</div>
                          </div>
                        )}
                      </div>
                    </div>
                  ))
                )}
              </div>
            </div>
          </>
        )}

        {view === "history" && !displayData && (
          <div>
            <div className="qc-history-title">Version history</div>
            <div className="qc-history-subtitle">
              ORGANIZED BY SKU · {history.length} RECORDS
            </div>

            {history.length === 0 ? (
              <div className="qc-empty-state">
                <Clock size={32} strokeWidth={1.5} />
                <div>No comparisons yet. Run your first check.</div>
              </div>
            ) : (
              <div className="qc-history-table">
                {Object.entries(
                  history.reduce((accumulator, record) => {
                    accumulator[record.sku] = accumulator[record.sku] || [];
                    accumulator[record.sku].push(record);
                    return accumulator;
                  }, {})
                ).map(([skuKey, records]) => (
                  <div key={skuKey} className="qc-history-group">
                    <div className="qc-history-group-header">
                      <span>{skuKey}</span>
                      <span>
                        {records.length} version{records.length > 1 ? "s" : ""}
                      </span>
                    </div>
                    {records.map((record) => (
                      <div
                        key={record.id}
                        className="qc-history-row"
                        onClick={() => {
                          setSelectedHistory(record);
                          setView("compare");
                        }}
                      >
                        <div>
                          <div className="qc-history-summary">{record.summary}</div>
                          <div className="qc-history-meta">
                            <span>{record.dateStr}</span>
                            <span>· {record.user}</span>
                            <span>
                              · {record.totalChanges} change
                              {record.totalChanges !== 1 ? "s" : ""}
                            </span>
                          </div>
                        </div>
                        <div className="qc-history-actions">
                          <button
                            className="qc-button qc-button-secondary qc-icon-button"
                            onClick={(event) => {
                              event.stopPropagation();
                              deleteRecord(record.id);
                            }}
                          >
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

      <footer className="qc-footer">
        MVP WEBSITE · AI-POWERED PACKAGING DIFF · HISTORY SAVED IN THIS BROWSER
      </footer>
    </div>
  );
}

function AnnotatedImage({
  imageUrl,
  changes,
  diffHints,
  locationKey,
  hoveredChange
}) {
  const containerRef = useRef(null);
  const isPdf = imageUrl && imageUrl.startsWith("data:application/pdf");

  return (
    <div ref={containerRef} className="qc-annotated-frame">
      {isPdf ? (
        <div className="qc-pdf-preview">
          <FileText size={48} strokeWidth={1.2} />
          <div>
            PDF preview is not rendered here.
            <br />
            The file can still be analyzed by the AI route.
          </div>
        </div>
      ) : (
        <>
          <img src={imageUrl} alt="" className="qc-annotated-image" />
          <svg
            className="qc-annotation-overlay"
            viewBox="0 0 100 100"
            preserveAspectRatio="none"
          >
            {diffHints.map((hint) => (
              <rect
                key={hint.id}
                x={hint.x}
                y={hint.y}
                width={hint.width}
                height={hint.height}
                fill="rgba(24, 144, 255, 0.08)"
                stroke="rgba(24, 144, 255, 0.85)"
                strokeWidth={0.28}
                strokeDasharray="1.4 0.9"
                vectorEffect="non-scaling-stroke"
              />
            ))}
            {changes.map((change, index) => {
              const location = change[locationKey];
              if (!location) return null;

              const isHovered = hoveredChange === index;
              const color = severityColor(change.severity);
              const cx = location.x + location.width / 2;
              const cy = location.y + location.height / 2;
              const rx = Math.max(location.width / 2, 2);
              const ry = Math.max(location.height / 2, 2);

              return (
                <g key={`${locationKey}-${index}`}>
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
                  />
                  <circle
                    cx={location.x + location.width + 1.5}
                    cy={location.y - 1}
                    r={1.8}
                    fill={color}
                    stroke="white"
                    strokeWidth={0.3}
                    vectorEffect="non-scaling-stroke"
                  />
                  <text
                    x={location.x + location.width + 1.5}
                    y={location.y - 0.4}
                    fontSize={2}
                    fill="white"
                    textAnchor="middle"
                    fontFamily="var(--font-mono)"
                    fontWeight={700}
                  >
                    {index + 1}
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
