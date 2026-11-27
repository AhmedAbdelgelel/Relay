import { describe, expect, it } from "vitest";
import { checkLexicalCompatibility, extractLatestUserText } from "../../src/policy/lexicalGuard.js";

describe("lexicalGuard", () => {
  it("extracts latest user message from ChatRequest or formatted promptText", () => {
    expect(
      extractLatestUserText({
        model: "m",
        temperature: 1,
        stream: false,
        messages: [
          { role: "system", content: "be concise" },
          { role: "user", content: "first question" },
          { role: "assistant", content: "first answer" },
          { role: "user", content: "  second question  " },
        ],
      }),
    ).toBe("second question");

    expect(extractLatestUserText("system: be concise\nuser: hello world")).toBe("hello world");
  });

  it("blocks numeric, version, and price swaps even at high cosine", () => {
    expect(
      checkLexicalCompatibility("Set the connection timeout to 30 seconds.", "Set the connection timeout to 60 seconds."),
    ).toEqual({ ok: false, reason: "numeric-mismatch" });

    expect(
      checkLexicalCompatibility("Compare the 2022 and 2023 revenue figures.", "Compare the 2023 and 2024 revenue figures."),
    ).toEqual({ ok: false, reason: "numeric-mismatch" });

    expect(
      checkLexicalCompatibility("What changed in version 2.4.0?", "What changed in version 2.5.0?"),
    ).toEqual({ ok: false, reason: "numeric-mismatch" });

    expect(
      checkLexicalCompatibility("List the top five security risks.", "List the top ten security risks."),
    ).toEqual({ ok: false, reason: "numeric-mismatch" });

    expect(
      checkLexicalCompatibility("The invoice total was $1,250.", "The invoice total was EUR 1,250."),
    ).toEqual({ ok: false, reason: "numeric-mismatch" });
  });

  it("blocks calendar/month/cadence swaps", () => {
    expect(
      checkLexicalCompatibility(
        "Renew the certificate before December 31, 2025.",
        "Renew the certificate before June 30, 2025.",
      ).ok,
    ).toBe(false);

    expect(
      checkLexicalCompatibility(
        "What is the refund policy for annual subscriptions?",
        "What is the refund policy for monthly subscriptions?",
      ),
    ).toEqual({ ok: false, reason: "temporal-mismatch" });

    expect(
      checkLexicalCompatibility("Summarize the Q1 2025 earnings report.", "Summarize the Q2 2025 earnings report."),
    ).toEqual({ ok: false, reason: "temporal-mismatch" });
  });

  it("blocks negation and constraint mismatches", () => {
    expect(
      checkLexicalCompatibility(
        "Write a Python function that sorts integers.",
        "Write a Python function that sorts integers without using built-in sort.",
      ),
    ).toEqual({ ok: false, reason: "negation-mismatch" });

    expect(
      checkLexicalCompatibility(
        "Generate a JSON schema for a user profile.",
        "Generate a YAML schema for a user profile.",
      ),
    ).toEqual({ ok: false, reason: "constraint-mismatch" });

    expect(
      checkLexicalCompatibility(
        "Write an email asking for a deadline extension.",
        "Write a formal email asking for a deadline extension.",
      ),
    ).toEqual({ ok: false, reason: "constraint-mismatch" });
  });

  it("allows genuine paraphrases with equivalent numbers, dates, and constraints", () => {
    expect(
      checkLexicalCompatibility(
        "Find flights from Berlin to Lisbon for two adults.",
        "Search for flights from Berlin to Lisbon for 2 adults.",
      ),
    ).toEqual({ ok: true, reason: "ok" });

    expect(
      checkLexicalCompatibility(
        "Schedule the project kickoff meeting for March 3, 2025.",
        "Book the project kickoff meeting for 3 March 2025.",
      ),
    ).toEqual({ ok: true, reason: "ok" });

    expect(
      checkLexicalCompatibility(
        "What is the refund policy for annual subscriptions?",
        "How does the refund policy work for yearly subscriptions?",
      ),
    ).toEqual({ ok: true, reason: "ok" });

    expect(
      checkLexicalCompatibility("What is the capital of France?", "Which city is the capital of France?"),
    ).toEqual({ ok: true, reason: "ok" });
  });
});
