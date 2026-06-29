import ollama from "ollama";

/**
 * Checks installed Ollama models and selects the best available one.
 * Falls back to ornith:9b if the preferred model is not found, or the first available model.
 */
export async function getBestAvailableModel(preferredModel: string = "ornith:35b"): Promise<string> {
  try {
    const listResponse = await ollama.list();
    const models = listResponse.models || [];
    
    // Clean tag comparison (strips :latest and common Ollama quantization tags)
    const cleanTagName = (name: string) => {
      return name.replace(/:(?:latest)?$/, "")
                 .replace(/[-_.](?:q\d[a-z0-9_]*|f\d+|int\d+|gguf)$/i, "");
    };
    const cleanPreferred = cleanTagName(preferredModel);

    // Check if preferred model exists
    const hasPreferred = models.some(m => cleanTagName(m.name) === cleanPreferred);
    if (hasPreferred) {
      return preferredModel;
    }
    
    // Fallback 1: ornith:9b
    const fallbackModel = "ornith:9b";
    const cleanFallback = cleanTagName(fallbackModel);
    const hasFallback = models.some(m => cleanTagName(m.name) === cleanFallback);
    if (hasFallback) {
      console.warn(`\n[Ollama] Model '${preferredModel}' not found. Falling back to '${fallbackModel}'`);
      return fallbackModel;
    }
    
    // Fallback 2: First available model
    if (models.length > 0) {
      const firstModel = models[0].name;
      console.warn(`\n[Ollama] Neither '${preferredModel}' nor '${fallbackModel}' found. Falling back to first available: '${firstModel}'`);
      return firstModel;
    }
    
    throw new Error("No models installed in Ollama. Please run 'ollama run ornith:9b' or 'ollama run ornith:35b' to install a model.");
  } catch (error: any) {
    throw new Error(`Failed to check Ollama models: ${error.message}`);
  }
}

/**
 * Helper to communicate with Ollama and stream responses.
 */
async function streamChat(options: {
  systemPrompt: string;
  userPrompt: string;
  modelName: string;
  contextSize: number;
  onToken: (token: string) => void;
  errorContext: string;
}): Promise<string> {
  try {
    const response = await ollama.chat({
      model: options.modelName,
      messages: [
        {
          role: "system",
          content: options.systemPrompt
        },
        {
          role: "user",
          content: options.userPrompt
        }
      ],
      options: {
        num_ctx: options.contextSize
      },
      stream: true
    });
    
    const chunks: string[] = [];
    try {
      for await (const chunk of response) {
        const token = chunk.message?.content ?? "";
        if (!token) continue;
        chunks.push(token);
        options.onToken(token);
      }
      return chunks.join("");
    } catch (streamError: any) {
      if (chunks.length > 0) {
        console.warn(`\n[Ollama] Warning: Stream interrupted mid-generation: ${streamError.message}. Returning partial response.`);
        return chunks.join("");
      }
      throw streamError;
    }
  } catch (error: any) {
    if (error.message?.includes("context_length_exceeded")) {
      throw new Error(`Ollama ${options.errorContext} bağlam boyutu aşıldı (context length exceeded). Lütfen --context parametresiyle bağlam boyutunu artırın veya --staged kullanarak daha küçük kod değişikliklerini gözden geçirin.`);
    }
    throw new Error(`Ollama ${options.errorContext.toLowerCase()} inference failed: ${error.message}`);
  }
}

/**
 * Sends the review prompt to Ollama and streams the response back token by token.
 */
export async function generateReviewStream(
  prompt: string,
  modelName: string,
  contextSize: number,
  onToken: (token: string) => void
): Promise<string> {
  const systemPrompt = `You are an expert senior software engineer and security reviewer.
Your goal is to perform a strict code review on the provided git changes (diff) and report issues.

Follow these rules:
1. Focus on structural correctness, logic bugs, security flaws, performance issues, and API signature breaks.
2. Use the provided Codebase Context (caller references and symbol definitions fetched from the codebase graph) to check if other parts of the project will break due to these changes.
3. Be direct, concise, and highly technical. Skip long introductory or concluding text.
4. Format your feedback in clean Markdown using headings, code blocks, and bullet points. Use emojis for warning/tip severity.`;

  return streamChat({
    systemPrompt,
    userPrompt: prompt,
    modelName,
    contextSize,
    onToken,
    errorContext: "Gözden Geçirme"
  });
}

/**
 * Sends the draft review along with the code and compiler context to the Critic LLM for verification.
 * Streams the final refined report back token by token.
 */
export async function generateCriticStream(
  prompt: string,
  modelName: string,
  contextSize: number,
  onToken: (token: string) => void
): Promise<string> {
  const systemPrompt = `You are the Chef (Critic/Verifier) of an agentic code review pipeline.
Your job is to strictly challenge, audit, and refine a draft code review report.
You must review the draft findings against the Git Diff, the Codebase Context, and the Static Analysis compiler output.

Follow these rules:
1. Identify and remove any False Positives in the draft report (e.g. incorrect line numbers, misunderstood logic flows, false compiler assumptions, or warnings about correctly implemented patterns).
2. Cross-reference any static analysis compiler errors with the draft report. Ensure compilation failures are clearly highlighted.
3. Be skeptical, highly technical, and direct. Keep only real, confirmed issues.
4. Output ONLY the final verified issues and recommendations. Do NOT include any meta-sections, audit summaries, tables of changes to the draft report, lists of removed findings, or mentions of false positives that were stripped. The final output must read like a direct, clean code review report containing only confirmed findings that need developer action.
5. If there are valid findings that are minor or completely negligible, report them but do not exaggerate their severity (keep them as Low/Info). Do not force findings if the changes look clean.
6. At the very end of the report, print a final status block in the following format:
   - "STATUS: APPROVED" (if there are zero issues of any severity).
   - "STATUS: APPROVED WITH SUGGESTIONS" (if there are only low/info severity recommendations, but no critical/medium issues).
   - "STATUS: REQUEST CHANGES" (if there are critical, high, or medium severity issues that must be addressed).
7. Format the final output in clean Markdown using headings, lists, tables, and code blocks.`;

  return streamChat({
    systemPrompt,
    userPrompt: prompt,
    modelName,
    contextSize,
    onToken,
    errorContext: "Critic"
  });
}

