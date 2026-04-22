const ANTHROPIC_URL = "https://api.anthropic.com/v1/messages";
const SUPPORTED_IMAGE_TYPES = new Set([
  "image/jpeg",
  "image/png",
  "image/gif",
  "image/webp"
]);

const RESPONSE_FORMAT = `Respond ONLY with valid JSON in this exact format, no markdown fences, no preamble:
{
  "summary": "one-sentence summary of overall changes",
  "totalChanges": number,
  "changes": [ {category, description, severity, locationA, locationB, oldValue, newValue}, ... ]
}

If the two files appear identical, return {"summary": "No changes detected", "totalChanges": 0, "changes": []}.`;

const GENERAL_COMPARISON_PROMPT = `You are a packaging design quality checker for a retail agency. Compare VERSION A (first file) and VERSION B (second file) of the same packaging artwork. Identify ALL differences between them across these categories:

1. TEXT: copy changes, nutrition numbers, legal text, ingredient lists, barcodes, any typography content
2. MISSING/ADDED: elements present in one version but not the other (logos, icons, certifications, badges)
3. POSITION/LAYOUT: elements that have moved or shifted
4. COLOR: any color differences in backgrounds, text, or graphics
5. FONT: differences in font family, weight, size, or style

Barcode check is mandatory:
- Carefully inspect both the barcode bars and the printed barcode digits underneath.
- If the barcode graphic changes, the digits change, or one barcode is missing, report it even if it is a small visual difference.
- Barcode, nutrition, legal, and numeric changes should be treated as HIGH severity.

For each difference, provide:
- category (one of: TEXT, MISSING_ADDED, POSITION, COLOR, FONT)
- description (clear, specific - what changed from A to B)
- severity (HIGH for legal/nutrition/numbers, MEDIUM for text copy, LOW for aesthetic)
- locationA: approximate location in Version A as {x, y, width, height} with values 0-100 (percentage of image dimensions). Use null if the element is not present in A.
- locationB: same for Version B. Use null if not present in B.
- oldValue: the value in A (or "not present")
- newValue: the value in B (or "not present")

${RESPONSE_FORMAT}`;

const TEXT_COMPARISON_PROMPT = `You are doing a second, text-critical packaging review. Focus on tiny text and culturally important text that the first pass may miss.

Mandatory checks:
- Chinese characters and any non-Latin text
- barcode digits and barcode graphic changes
- nutrition tables, weights, percentages, dates, batch codes, and all numbers
- ingredients, legal copy, warnings, certifications, and symbols
- punctuation, spacing, and single-character differences

Be conservative and report any likely text difference, even if small.
If text appears partially blurry or hard to read, use your best effort and report probable differences.

Only report real differences you can see between Version A and Version B.

For each difference, provide:
- category (use TEXT unless the item is clearly missing, added, moved, or recolored)
- description
- severity
- locationA
- locationB
- oldValue
- newValue

Treat Chinese character changes, barcode changes, legal copy changes, and numeric changes as HIGH severity.

${RESPONSE_FORMAT}`;

const TEXT_EXTRACTION_FORMAT = `Respond ONLY with valid JSON in this exact format, no markdown fences, no preamble:
{
  "versionLabel": "A or B",
  "blocks": [
    {
      "text": "exact extracted text",
      "normalizedText": "same text normalized for comparison",
      "type": "barcode|nutrition|legal|ingredients|warning|headline|body|table|other",
      "location": {"x": number, "y": number, "width": number, "height": number}
    }
  ]
}`;

const TEXT_EXTRACTION_PROMPT = `You are extracting packaging text from one uploaded artwork.

Instructions:
- Read as much visible text as possible from the pack.
- Pay extra attention to Chinese characters, numbers, punctuation, barcode digits, nutrition tables, ingredient lists, warnings, dates, percentages, weights, legal copy, and certification text.
- Preserve exact text when possible.
- If a line is partly unclear, still extract your best reading.
- Break the result into small text blocks with approximate locations using 0-100 percentages.
- normalizedText should be a comparison-friendly version of the text with repeated spaces removed, but keep important characters and numbers.

${TEXT_EXTRACTION_FORMAT}`;

const EXTRACTED_TEXT_COMPARISON_PROMPT = `You are comparing two OCR-style text extraction outputs from packaging artwork Version A and Version B.

Your job:
- Find meaningful text differences between Version A and Version B.
- Focus especially on Chinese characters, barcode digits, nutrition numbers, legal copy, ingredients, warnings, dates, punctuation, and single-character changes.
- Treat Chinese character changes, barcode changes, legal copy changes, and numeric changes as HIGH severity.
- Use the block locations provided in the OCR data for locationA and locationB.
- If one side has a matching block but changed text, compare them directly.
- If a block exists on one side but not the other, mark it as missing/added.

${RESPONSE_FORMAT}`;

const BARCODE_COMPARISON_PROMPT = `You are doing a barcode-only packaging review.

Your job:
- Inspect both versions for any barcode differences.
- Compare both the barcode graphic and the printed barcode digits underneath.
- Report if the barcode number changed, if bars changed, if the barcode moved, resized, disappeared, or became less readable.
- Treat every barcode difference as HIGH severity.
- Use category TEXT if the digits changed, POSITION if it moved, MISSING_ADDED if one is missing, and COLOR if barcode print color/contrast changed.

If no barcode difference is visible, return "No changes detected".

${RESPONSE_FORMAT}`;

const NUMERIC_LEGAL_COMPARISON_PROMPT = `You are doing a strict numbers-and-legal packaging review.

Focus only on:
- nutrition tables
- weights, measures, dates, percentages, batch codes, serving sizes, calories, and all numbers
- ingredients and allergen statements
- legal copy, claims, warnings, certifications, symbols, and compliance text
- Chinese characters and any non-Latin text inside those sections

Rules:
- Even a one-character or one-digit difference matters.
- Treat legal, regulatory, barcode, nutrition, and numeric changes as HIGH severity.
- Be conservative and report probable differences when the text is small but visibly changed.
- Ignore purely decorative changes unless they affect meaning.

${RESPONSE_FORMAT}`;

const COLOR_COMPARISON_PROMPT = `You are doing a color-only packaging review.

Focus only on color and print appearance differences:
- hue shifts
- saturation shifts
- brightness or darkness changes
- contrast changes
- background color changes
- color separation or print-plate style differences
- areas where one version has more or less ink, tint, or color density

Rules:
- Ignore text wording changes unless the ink color itself changed.
- Report subtle but visible color differences.
- Use category COLOR unless a color change clearly causes a missing/added effect.
- Treat color changes that affect compliance marks, warnings, barcodes, or key branding as HIGH severity.

${RESPONSE_FORMAT}`;

const CROP_COMPARISON_PROMPT = `You are reviewing a zoomed-in crop from two versions of packaging artwork.

This crop comes from a machine-detected changed zone, so inspect it very carefully.

Focus on:
- tiny text changes
- barcode details
- icon changes
- color shifts
- fine layout movement
- small symbols, punctuation, and single-character differences

Only report differences visible inside this crop.
Treat meaningful text, barcode, legal, and numeric changes as HIGH severity.

${RESPONSE_FORMAT}`;

function parseDataUrl(dataUrl) {
  const match = /^data:(.+);base64,(.+)$/.exec(dataUrl || "");
  if (!match) {
    throw new Error("Invalid uploaded file format.");
  }

  return {
    mediaType: match[1],
    data: match[2]
  };
}

function blockType(mediaType) {
  return mediaType.startsWith("image/") ? "image" : "document";
}

function validateMediaType(mediaType) {
  if (SUPPORTED_IMAGE_TYPES.has(mediaType) || mediaType === "application/pdf") {
    return;
  }

  if (mediaType.startsWith("image/")) {
    throw new Error(
      "Unsupported image type. Please upload a PNG, JPG, GIF, or WEBP file."
    );
  }

  throw new Error("Unsupported file type. Please upload an image or PDF file.");
}

function extractAnthropicError(error) {
  if (!error) return null;
  if (typeof error === "string") return error;
  if (typeof error.message === "string") return error.message;
  if (typeof error.type === "string") return `Anthropic error: ${error.type}`;

  try {
    return JSON.stringify(error);
  } catch {
    return String(error);
  }
}

function formatDiffHints(diffHints) {
  if (!Array.isArray(diffHints) || diffHints.length === 0) {
    return "";
  }

  const lines = diffHints.map((hint, index) => {
    const x2 = Math.min(100, Number(hint.x) + Number(hint.width));
    const y2 = Math.min(100, Number(hint.y) + Number(hint.height));
    return `- Zone ${index + 1}: x ${hint.x}-${x2}, y ${hint.y}-${y2}, intensity ${hint.intensity}`;
  });

  return `Machine diff hints from a direct image comparison found likely changed zones. Inspect these carefully in both versions, but also check the whole pack:
${lines.join("\n")}`;
}

function formatCropHint(cropHint, index) {
  if (!cropHint?.location) return "";
  const { x, y, width, height } = cropHint.location;
  const x2 = Math.min(100, Number(x) + Number(width));
  const y2 = Math.min(100, Number(y) + Number(height));
  return `Zoomed crop ${index + 1} from the full pack covers approx. x ${x}-${x2}, y ${y}-${y2}.`;
}

function createComparisonContent(parsedA, parsedB, prompt, diffHintsText) {
  return [
    { type: "text", text: "VERSION A:" },
    {
      type: blockType(parsedA.mediaType),
      source: {
        type: "base64",
        media_type: parsedA.mediaType,
        data: parsedA.data
      }
    },
    { type: "text", text: "VERSION B:" },
    {
      type: blockType(parsedB.mediaType),
      source: {
        type: "base64",
        media_type: parsedB.mediaType,
        data: parsedB.data
      }
    },
    ...(diffHintsText ? [{ type: "text", text: diffHintsText }] : []),
    { type: "text", text: prompt }
  ];
}

function createSingleImageContent(parsedImage, prompt, versionLabel) {
  return [
    { type: "text", text: `VERSION ${versionLabel}:` },
    {
      type: blockType(parsedImage.mediaType),
      source: {
        type: "base64",
        media_type: parsedImage.mediaType,
        data: parsedImage.data
      }
    },
    { type: "text", text: `${prompt}\nVersion label: ${versionLabel}` }
  ];
}

async function callAnthropicComparison(
  parsedA,
  parsedB,
  prompt,
  diffHintsText,
  maxTokens = 1400
) {
  const anthropicResponse = await fetch(ANTHROPIC_URL, {
    method: "POST",
    headers: {
      "Content-Type": "application/json",
      "x-api-key": process.env.ANTHROPIC_API_KEY,
      "anthropic-version": "2023-06-01"
    },
    body: JSON.stringify({
      model: "claude-sonnet-4-20250514",
      max_tokens: maxTokens,
      messages: [
        {
          role: "user",
          content: createComparisonContent(parsedA, parsedB, prompt, diffHintsText)
        }
      ]
    })
  });

  const rawText = await anthropicResponse.text();
  let data = null;

  try {
    data = rawText ? JSON.parse(rawText) : null;
  } catch {
    data = null;
  }

  if (!anthropicResponse.ok || data?.error) {
    const message =
      extractAnthropicError(data?.error) ||
      rawText ||
      "The AI comparison request failed.";
    throw new Error(message);
  }

  const text = (data?.content || [])
    .filter((block) => block.type === "text")
    .map((block) => block.text)
    .join("\n")
    .replace(/```json|```/g, "")
    .trim();

  return JSON.parse(text);
}

async function callAnthropicSingleImage(parsedImage, prompt, versionLabel, maxTokens = 1800) {
  const anthropicResponse = await fetch(ANTHROPIC_URL, {
    method: "POST",
    headers: {
      "Content-Type": "application/json",
      "x-api-key": process.env.ANTHROPIC_API_KEY,
      "anthropic-version": "2023-06-01"
    },
    body: JSON.stringify({
      model: "claude-sonnet-4-20250514",
      max_tokens: maxTokens,
      messages: [
        {
          role: "user",
          content: createSingleImageContent(parsedImage, prompt, versionLabel)
        }
      ]
    })
  });

  const rawText = await anthropicResponse.text();
  let data = null;

  try {
    data = rawText ? JSON.parse(rawText) : null;
  } catch {
    data = null;
  }

  if (!anthropicResponse.ok || data?.error) {
    const message =
      extractAnthropicError(data?.error) ||
      rawText ||
      "The AI text extraction request failed.";
    throw new Error(message);
  }

  const text = (data?.content || [])
    .filter((block) => block.type === "text")
    .map((block) => block.text)
    .join("\n")
    .replace(/```json|```/g, "")
    .trim();

  return JSON.parse(text);
}

async function compareExtractedText(extractionA, extractionB) {
  const anthropicResponse = await fetch(ANTHROPIC_URL, {
    method: "POST",
    headers: {
      "Content-Type": "application/json",
      "x-api-key": process.env.ANTHROPIC_API_KEY,
      "anthropic-version": "2023-06-01"
    },
    body: JSON.stringify({
      model: "claude-sonnet-4-20250514",
      max_tokens: 1800,
      messages: [
        {
          role: "user",
          content: [
            {
              type: "text",
              text: `${EXTRACTED_TEXT_COMPARISON_PROMPT}

Version A extracted blocks:
${JSON.stringify(extractionA)}

Version B extracted blocks:
${JSON.stringify(extractionB)}`
            }
          ]
        }
      ]
    })
  });

  const rawText = await anthropicResponse.text();
  let data = null;

  try {
    data = rawText ? JSON.parse(rawText) : null;
  } catch {
    data = null;
  }

  if (!anthropicResponse.ok || data?.error) {
    const message =
      extractAnthropicError(data?.error) ||
      rawText ||
      "The AI text comparison request failed.";
    throw new Error(message);
  }

  const text = (data?.content || [])
    .filter((block) => block.type === "text")
    .map((block) => block.text)
    .join("\n")
    .replace(/```json|```/g, "")
    .trim();

  return JSON.parse(text);
}

async function compareSpecializedExtractedText(extractionA, extractionB, prompt) {
  const anthropicResponse = await fetch(ANTHROPIC_URL, {
    method: "POST",
    headers: {
      "Content-Type": "application/json",
      "x-api-key": process.env.ANTHROPIC_API_KEY,
      "anthropic-version": "2023-06-01"
    },
    body: JSON.stringify({
      model: "claude-sonnet-4-20250514",
      max_tokens: 1400,
      messages: [
        {
          role: "user",
          content: [
            {
              type: "text",
              text: `${prompt}

Version A extracted blocks:
${JSON.stringify(extractionA)}

Version B extracted blocks:
${JSON.stringify(extractionB)}`
            }
          ]
        }
      ]
    })
  });

  const rawText = await anthropicResponse.text();
  let data = null;

  try {
    data = rawText ? JSON.parse(rawText) : null;
  } catch {
    data = null;
  }

  if (!anthropicResponse.ok || data?.error) {
    const message =
      extractAnthropicError(data?.error) ||
      rawText ||
      "The specialized text comparison request failed.";
    throw new Error(message);
  }

  const text = (data?.content || [])
    .filter((block) => block.type === "text")
    .map((block) => block.text)
    .join("\n")
    .replace(/```json|```/g, "")
    .trim();

  return JSON.parse(text);
}

function locationKey(location) {
  if (!location) return "none";
  return [location.x, location.y, location.width, location.height]
    .map((value) => (typeof value === "number" ? value : ""))
    .join(":");
}

function normalizeChange(change) {
  return {
    category: change?.category || "TEXT",
    description: change?.description || "Difference detected",
    severity: change?.severity || "MEDIUM",
    locationA: change?.locationA ?? null,
    locationB: change?.locationB ?? null,
    oldValue: change?.oldValue ?? "",
    newValue: change?.newValue ?? ""
  };
}

function mergeResults(...results) {
  const seen = new Set();
  const changes = [];

  for (const result of results) {
    for (const rawChange of result?.changes || []) {
      const change = normalizeChange(rawChange);
      const key = [
        change.category,
        change.description.toLowerCase(),
        String(change.oldValue).toLowerCase(),
        String(change.newValue).toLowerCase(),
        locationKey(change.locationA),
        locationKey(change.locationB)
      ].join("|");

      if (!seen.has(key)) {
        seen.add(key);
        changes.push(change);
      }
    }
  }

  const summary =
    results
      .map((result) => result?.summary)
      .filter(Boolean)
      .join(" ")
      .trim() || "Comparison complete.";

  return {
    summary,
    totalChanges: changes.length,
    changes
  };
}

export async function POST(request) {
  if (!process.env.ANTHROPIC_API_KEY) {
    return Response.json(
      { error: "Missing ANTHROPIC_API_KEY in server environment." },
      { status: 500 }
    );
  }

  try {
    const body = await request.json();
    const { versionA, versionB, diffHints, cropHints } = body ?? {};

    if (!versionA?.dataUrl || !versionB?.dataUrl) {
      return Response.json(
        { error: "Both Version A and Version B are required." },
        { status: 400 }
      );
    }

    const parsedA = parseDataUrl(versionA.dataUrl);
    const parsedB = parseDataUrl(versionB.dataUrl);
    validateMediaType(parsedA.mediaType);
    validateMediaType(parsedB.mediaType);
    const diffHintsText = formatDiffHints(diffHints);

    const [generalResult, textResult, colorResult, extractionA, extractionB] = await Promise.all([
      callAnthropicComparison(
        parsedA,
        parsedB,
        GENERAL_COMPARISON_PROMPT,
        diffHintsText,
        1400
      ),
      callAnthropicComparison(
        parsedA,
        parsedB,
        TEXT_COMPARISON_PROMPT,
        diffHintsText,
        1800
      ),
      callAnthropicComparison(
        parsedA,
        parsedB,
        COLOR_COMPARISON_PROMPT,
        diffHintsText,
        1400
      ),
      callAnthropicSingleImage(parsedA, TEXT_EXTRACTION_PROMPT, "A", 2200),
      callAnthropicSingleImage(parsedB, TEXT_EXTRACTION_PROMPT, "B", 2200)
    ]);

    const [extractedTextResult, barcodeResult, numericLegalResult, cropResults] = await Promise.all([
      compareExtractedText(extractionA, extractionB),
      compareSpecializedExtractedText(
        extractionA,
        extractionB,
        BARCODE_COMPARISON_PROMPT
      ),
      compareSpecializedExtractedText(
        extractionA,
        extractionB,
        NUMERIC_LEGAL_COMPARISON_PROMPT
      ),
      Promise.all(
        (Array.isArray(cropHints) ? cropHints : []).slice(0, 4).map((cropHint, index) => {
          const parsedCropA = parseDataUrl(cropHint.versionADataUrl);
          const parsedCropB = parseDataUrl(cropHint.versionBDataUrl);
          validateMediaType(parsedCropA.mediaType);
          validateMediaType(parsedCropB.mediaType);

          return callAnthropicComparison(
            parsedCropA,
            parsedCropB,
            CROP_COMPARISON_PROMPT,
            formatCropHint(cropHint, index),
            1200
          );
        })
      )
    ]);

    return Response.json(
      mergeResults(
        generalResult,
        textResult,
        colorResult,
        extractedTextResult,
        barcodeResult,
        numericLegalResult,
        ...cropResults
      )
    );
  } catch (error) {
    return Response.json(
      {
        error:
          error instanceof Error
            ? error.message
            : "The comparison could not be completed."
      },
      { status: 500 }
    );
  }
}
