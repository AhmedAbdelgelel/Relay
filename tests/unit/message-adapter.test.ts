import { describe, expect, it } from "vitest";
import type { ChatRequest } from "../../src/domain/types.js";
import { adaptRequestForProvider } from "../../src/providers/messageAdapter.js";

function baseReq(over: Partial<ChatRequest> = {}): ChatRequest {
  return {
    model: "openai/gpt-oss-120b",
    messages: [{ role: "user", content: "hello" }],
    temperature: 1,
    stream: false,
    ...over,
  };
}

describe("adaptRequestForProvider (mid-session provider switching)", () => {
  it("does not mutate the input ChatRequest", () => {
    const req = baseReq({
      temperature: 1.7,
      messages: [
        { role: "assistant", content: "previous reply" },
        { role: "user", content: "follow up" },
      ],
    });
    const snapshot = JSON.stringify(req);
    const res = adaptRequestForProvider("anthropic", req, { targetModel: "claude-4" });
    expect(res.adapted).toBe(true);
    expect(JSON.stringify(req)).toBe(snapshot);
  });

  it("hoists mid-conversation system prompts and merges consecutive roles for strict providers", () => {
    const req = baseReq({
      messages: [
        { role: "system", content: "Rule 1" },
        { role: "user", content: "first" },
        { role: "user", content: "second" },
        { role: "system", content: "Rule 2" },
        { role: "assistant", content: "ok" },
        { role: "assistant", content: "more" },
        { role: "user", content: "next" },
      ],
    });
    for (const p of ["groq", "gemini", "anthropic"]) {
      const adapted = adaptRequestForProvider(p, req);
      expect(adapted.adapted).toBe(true);
      expect(adapted.req.messages[0]).toEqual({ role: "system", content: "Rule 1\nRule 2" });
      expect(adapted.req.messages.slice(1).map((m) => m.role)).toEqual(["user", "assistant", "user"]);
      expect(adapted.req.messages[1]!.content).toBe("first\n\nsecond");
      expect(adapted.req.messages[2]!.content).toBe("ok\n\nmore");
    }
  });

  it("ensures Anthropic starts with a user turn and clamps temperature to [0, 1]", () => {
    const req = baseReq({
      temperature: 1.8,
      messages: [
        { role: "system", content: "Be helpful" },
        { role: "assistant", content: "Earlier assistant greeting" },
        { role: "user", content: "Now continue in Claude" },
      ],
    });
    const adapted = adaptRequestForProvider("anthropic", req, { targetModel: "claude-4" });
    expect(adapted.req.model).toBe("claude-4");
    expect(adapted.req.temperature).toBe(1);
    expect(adapted.req.messages[0]).toEqual({ role: "system", content: "Be helpful" });
    expect(adapted.req.messages[1]!.role).toBe("user");
    expect(adapted.req.messages[2]!.role).toBe("assistant");
    expect(adapted.req.messages[3]!.role).toBe("user");
  });

  it("strips groq/ prefix when targeting Groq", () => {
    const res = adaptRequestForProvider("groq", baseReq({ model: "groq/openai/gpt-oss-120b" }), {
      stripPrefix: "groq/",
    });
    expect(res.adapted).toBe(true);
    expect(res.req.model).toBe("openai/gpt-oss-120b");
  });
});
