export const testOperatorEnv: NodeJS.ProcessEnv = {
  CONTROL_TOWER_USERNAME: "test-operator",
  CONTROL_TOWER_PASSWORD: "test-password",
  CONTROL_TOWER_OPERATOR_NAME: "Test Operatore",
};

export async function loginTestOperator(baseUrl: string): Promise<string> {
  const response = await fetch(`${baseUrl}/api/auth/login`, {
    method: "POST",
    headers: { "content-type": "application/json" },
    body: JSON.stringify({
      username: testOperatorEnv.CONTROL_TOWER_USERNAME,
      password: testOperatorEnv.CONTROL_TOWER_PASSWORD,
    }),
  });
  if (!response.ok) throw new Error(`Test operator login failed with HTTP ${response.status}.`);
  const cookie = response.headers.get("set-cookie")?.split(";")[0];
  if (!cookie) throw new Error("Test operator login did not return a session cookie.");
  return cookie;
}
