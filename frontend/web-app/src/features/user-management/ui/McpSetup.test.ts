import { expect, it } from "vitest";
import { setupFor } from "./McpSetup";

it("restricts the server to known HTTPS origins and isolates client and environment variables", () => {
  for (const origin of ["http://online.honey.school", "https://online.honey.school.bad.test", "https://example.com", "https://online.honey.school:1234"]) {
    expect(setupFor(origin, "codex")).toBeNull();
  }
  for (const origin of ["https://dev.online.honey.school", "https://dev.online.honeyschool.ru", "https://online.honey.school", "https://online.honeyschool.ru"]) {
    const variables = new Set<string>();
    for (const client of ["codex", "claude", "cursor", "other"] as const) {
      const setup = setupFor(origin, client)!;
      expect(setup.url).toEqual(origin + "/api/mcp");
      expect(setup.environment).toBe(origin.includes("dev.") ? "DEV" : "PROD");
      expect(setup.variable).toContain(setup.environment);
      expect(setup.snippet).toContain(setup.variable);
      expect(setup.snippet).toContain(setup.url);
      expect(setup.snippet).not.toContain("hsm1.");
      variables.add(setup.variable);
      if (client === "cursor") expect(JSON.parse(setup.snippet).mcpServers).toBeDefined();
    }
    expect(variables.size).toBe(4);
  }
});
