import { createHash, randomBytes, timingSafeEqual } from "node:crypto";
import type { Express, NextFunction, Request, Response, RequestHandler } from "express";
import type { OperatorType } from "@nova/shared";

const sessionCookie = "nova_operator_session";
const sessionDurationMs = 8 * 60 * 60 * 1000;
const failedLoginWindowMs = 60 * 1000;
const maxFailedLogins = 5;
const localOperatorType: OperatorType = { id: "l2", label: "Operatore L2" };

interface OperatorSession {
  expiresAt: number;
  operatorName: string;
  operatorUsername: string;
  operatorType: OperatorType;
}

interface FailedLoginWindow {
  count: number;
  resetAt: number;
}

const sessions = new Map<string, OperatorSession>();
const failedLogins = new Map<string, FailedLoginWindow>();

function getCredentials(env: NodeJS.ProcessEnv): { username: string; password: string; operatorName: string } | null {
  const username = env.CONTROL_TOWER_USERNAME?.trim();
  const password = env.CONTROL_TOWER_PASSWORD;
  if (!username || !password) return null;
  const operatorName = env.CONTROL_TOWER_OPERATOR_NAME?.trim() || (username === "a.dimeglio" ? "Agostino Di Meglio" : username);
  return { username, password, operatorName };
}

function getCookieValue(request: Request, name: string): string | null {
  const cookie = request.headers.cookie?.split(";").map((part) => part.trim())
    .find((part) => part.startsWith(`${name}=`));
  return cookie ? decodeURIComponent(cookie.slice(name.length + 1)) : null;
}

function getActiveSession(request: Request): OperatorSession | null {
  const token = getCookieValue(request, sessionCookie);
  if (!token) return null;
  const session = sessions.get(token);
  if (!session) return null;
  if (session.expiresAt <= Date.now()) {
    sessions.delete(token);
    return null;
  }
  return session;
}

function secureEqual(left: string, right: string): boolean {
  const leftHash = createHash("sha256").update(left).digest();
  const rightHash = createHash("sha256").update(right).digest();
  return timingSafeEqual(leftHash, rightHash);
}

export function registerOperatorSessionRoutes(app: Express, env: NodeJS.ProcessEnv = process.env): void {
  app.get("/api/auth/status", (req, res) => {
    const required = true;
    const configured = Boolean(getCredentials(env));
    const session = getActiveSession(req);
    return res.json({
      required,
      configured,
      authenticated: Boolean(session),
      operatorName: session?.operatorName ?? null,
      operatorUsername: session?.operatorUsername ?? null,
      operatorType: session?.operatorType ?? null,
    });
  });

  app.post("/api/auth/login", (req, res) => {
    const credentials = getCredentials(env);
    if (!credentials) return res.status(503).json({ error: "Configurare username e password operatore nel backend." });

    const ip = req.ip || "unknown";
    const now = Date.now();
    const window = failedLogins.get(ip);
    if (window && window.resetAt > now && window.count >= maxFailedLogins) {
      return res.status(429).json({ error: "Troppi tentativi di accesso; riprovare tra un minuto." });
    }
    if (window && window.resetAt <= now) failedLogins.delete(ip);

    const username = typeof req.body?.username === "string" ? req.body.username : "";
    const password = typeof req.body?.password === "string" ? req.body.password : "";
    if (!secureEqual(username, credentials.username) || !secureEqual(password, credentials.password)) {
      const current = failedLogins.get(ip);
      failedLogins.set(ip, {
        count: (current?.count ?? 0) + 1,
        resetAt: current?.resetAt && current.resetAt > now ? current.resetAt : now + failedLoginWindowMs,
      });
      return res.status(401).json({ error: "Credenziali operatore non valide." });
    }

    failedLogins.delete(ip);
    const token = randomBytes(32).toString("base64url");
    const expiresAt = now + sessionDurationMs;
    const profile = {
      operatorName: credentials.operatorName, operatorUsername: credentials.username, operatorType: localOperatorType,
    };
    sessions.set(token, { expiresAt, ...profile });
    const secure = req.secure ? "; Secure" : "";
    res.setHeader(
      "Set-Cookie",
      `${sessionCookie}=${encodeURIComponent(token)}; HttpOnly; SameSite=Strict; Path=/; Max-Age=${sessionDurationMs / 1000}${secure}`,
    );
    return res.json({ authenticated: true, ...profile });
  });

  app.post("/api/auth/logout", (req, res) => {
    const token = getCookieValue(req, sessionCookie);
    if (token) sessions.delete(token);
    res.setHeader("Set-Cookie", `${sessionCookie}=; HttpOnly; SameSite=Strict; Path=/; Max-Age=0${req.secure ? "; Secure" : ""}`);
    return res.json({ authenticated: false });
  });
}

export function requireApplicationSession(env: NodeJS.ProcessEnv = process.env): RequestHandler {
  return (req: Request, res: Response, next: NextFunction) => {
    if (!getCredentials(env)) {
      return res.status(503).json({ error: "Configurare username e password operatore nel backend prima di accedere all'applicazione." });
    }
    const session = getActiveSession(req);
    if (!session) return res.status(401).json({ error: "Accedere come operatore per utilizzare l'applicazione." });
    res.locals.operatorName = session.operatorName;
    return next();
  };
}

export function requireOperatorSession(env: NodeJS.ProcessEnv = process.env): RequestHandler {
  const requireSession = requireApplicationSession(env);
  return (req: Request, res: Response, next: NextFunction) => {
    if (!env.AZURE_DEVOPS_PAT?.trim()) {
      return res.status(503).json({ error: "Il PAT Azure DevOps non è configurato nel backend." });
    }
    return requireSession(req, res, next);
  };
}
