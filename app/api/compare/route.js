const ANTHROPIC_URL = "https://api.anthropic.com/v1/messages";
const SUPPORTED_IMAGE_TYPES = new Set([
  "image/jpeg",
  "image/png",
  "image/gif",
  "image/webp"
]);

const COMPARISON_PROMPT = `You are a packaging design quality checker for a retail agency. Compare VERSION A (first file) and VERSION B (second file) of the same packaging artwork. Identify ALL differences between them across these categories:

1. TEXT: copy changes, nutrition numbers, legal text, ingredient lists, barcodes, any typography content
2. MISSING/ADDED: elements present in one version but not the other (logos, icons, certifications, badges)
3. POSITION/LAYOUT: elements that have moved or shifted
4. COLOR: any color differences in backgrounds, text, or graphics
5. FONT: differences in font family, weight, size, or style

For each difference, provide:
- category (one of: TEXT, MISSING_ADDED, POSITION, COLOR, FONT)
- description (clear, specific - what changed from A to B)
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

export async function POST(request) {
  if (!process.env.ANTHROPIC_API_KEY) {
    return Response.json(
      { error: "Missing ANTHROPIC_API_KEY in server environment." },
      { status: 500 }
    );
  }

  try {
    const body = await request.json();
    const { versionA, versionB } = body ?? {};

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
              { type: "text", text: COMPARISON_PROMPT }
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

    if (!anthropicResponse.ok || data.error) {
      const message =
        extractAnthropicError(data?.error) ||
        rawText ||
        "The AI comparison request failed.";
      return Response.json({ error: message }, { status: anthropicResponse.status || 500 });
    }

    const text = (data.content || [])
      .filter((block) => block.type === "text")
      .map((block) => block.text)
      .join("\n")
      .replace(/```json|```/g, "")
      .trim();

    const parsed = JSON.parse(text);
    return Response.json(parsed);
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
