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
    throw new Error("API non disponibile. Avviare il backend e riprovare.", { cause: error });
  }
  let payload: T & { error?: string };
  try {
    payload = await response.json() as T & { error?: string };
  } catch (error) {
    throw new Error("La risposta API non è valida.", { cause: error });
  }
  if (response.status === 401 && !path.startsWith("/auth/") && typeof window !== "undefined") {
    window.dispatchEvent(new Event("nova:operator-session-expired"));
  }
  if (!response.ok) throw new Error(payload.error ?? `Errore HTTP ${response.status}`);
  return payload;
}
