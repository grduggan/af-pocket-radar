export interface SpeechRecognitionLike {
  continuous: boolean;
  interimResults: boolean;
  lang: string;
  onresult: ((event: { results: ArrayLike<ArrayLike<{ transcript: string }>> }) => void) | null;
  onerror: (() => void) | null;
  onend: (() => void) | null;
  start: () => void;
  stop: () => void;
  abort: () => void;
}

export type SpeechRecognitionConstructor = new () => SpeechRecognitionLike;

/**
 * Starts a fresh SpeechRecognition instance, aborting any stale instance first
 * and clearing `recognitionRef.current` in both `onend` and `onerror`.
 */
export function startFreshSpeechRecognition(opts: {
  RecognitionCtor: SpeechRecognitionConstructor;
  recognitionRef: { current: SpeechRecognitionLike | null };
  onTranscript: (transcript: string) => void;
  onFinish: () => void;
}): boolean {
  if (opts.recognitionRef.current) {
    try {
      opts.recognitionRef.current.abort();
    } catch {
      // ignore abort errors on stale instance
    }
    opts.recognitionRef.current = null;
  }

  const recognition = new opts.RecognitionCtor();
  recognition.continuous = false;
  recognition.interimResults = true;
  recognition.lang = "en-US";

  recognition.onresult = (event) => {
    let transcript = "";
    for (let i = 0; i < event.results.length; i += 1) {
      const res = event.results[i];
      if (res && res[0]?.transcript) {
        transcript += res[0].transcript;
      }
    }
    const trimmed = transcript.trim();
    if (trimmed) {
      opts.onTranscript(trimmed);
    }
  };

  const cleanup = () => {
    if (opts.recognitionRef.current === recognition) {
      opts.recognitionRef.current = null;
      opts.onFinish();
    }
  };

  recognition.onerror = cleanup;
  recognition.onend = cleanup;

  opts.recognitionRef.current = recognition;
  try {
    recognition.start();
    return true;
  } catch {
    cleanup();
    return false;
  }
}

/**
 * Stops and clears the active SpeechRecognition instance.
 */
export function stopActiveSpeechRecognition(recognitionRef: {
  current: SpeechRecognitionLike | null;
}): void {
  const active = recognitionRef.current;
  recognitionRef.current = null;
  if (!active) return;
  try {
    active.stop();
  } catch {
    // ignore stop errors
  }
}
