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
 * Helper to communicate with Ollama and stream chat messages.
 * 
 * @param options.messages Chat messages history to send.
 * @param options.modelName Ollama model name to run.
 * @param options.contextSize Context length threshold.
 * @param options.onToken Stream chunk callback.
 * @param options.errorContext Identifier used to format user-friendly errors in case of failures.
 */
export async function generateChatStream(options: {
  messages: Array<{ role: string; content: string }>;
  modelName: string;
  contextSize: number;
  onToken: (token: string) => void;
  errorContext: string;
}): Promise<string> {
  try {
    // Cap context size for smaller 7b/9b models to 32k to prevent context_length_exceeded OOM errors
    const effectiveContextSize = options.modelName.includes("35b") || options.modelName.includes("70b")
      ? options.contextSize
      : Math.min(options.contextSize, 32768);

    const response = await ollama.chat({
      model: options.modelName,
      messages: options.messages,
      options: {
        num_ctx: effectiveContextSize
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
      throw new Error(`Ollama context length exceeded for ${options.errorContext}. Please increase --context parameter or use --staged to review smaller diffs.`);
    }
    throw new Error(`Ollama ${options.errorContext.toLowerCase()} inference failed: ${error.message}`);
  }
}



