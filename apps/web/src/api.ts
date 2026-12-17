export class ApiUnavailableError extends Error {
  constructor(options?: ErrorOptions) {
    super("API non disponibile. Avviare il backend e riprovare.", options);
  }
}

export async function api<T>(path: string, init?: RequestInit): Promise<T> {
  let response: Response;
  try {
    response = await fetch(`/api${path}`, {
      ...init,
      headers: {
        "content-type": "application/json",
        ...init?.headers,
      },
    });
  } catch (error) {
    throw new ApiUnavailableError({ cause: error });
  }
  if (response.status === 401 && !path.startsWith("/auth/") && typeof window !== "undefined") {
    window.dispatchEvent(new Event("nova:operator-session-expired"));
  }
  let payload: T & { error?: string };
  try {
    payload = await response.json() as T & { error?: string };
  } catch (error) {
    // Vite can return an empty HTTP 500 while its backend proxy is disconnected.
    const contentType = response.headers.get("content-type") ?? "";
    if ([502, 503, 504].includes(response.status) || (response.status === 500 && !contentType)) {
      throw new ApiUnavailableError({ cause: error });
    }
    if (contentType.includes("text/html")) {
      throw new Error(`La risposta API non è valida. /api${path.split("?")[0]} ha restituito una pagina HTML (HTTP ${response.status}).`, { cause: error });
    }
    throw new Error("La risposta API non è valida.", { cause: error });
  }
  if (!response.ok) throw new Error(payload?.error ?? `Errore HTTP ${response.status}`);
  return payload;
}
