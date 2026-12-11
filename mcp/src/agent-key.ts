import { chmodSync, readFileSync, statSync, writeFileSync } from "node:fs";

// The agent's own key: the mnemonic that signs its payments and requests and
// pays their fees. The MCP server owns it, so nobody has to copy seed words:
//
//   1. AGENT_MNEMONIC (process environment, then mcp/.env.local): an override;
//   2. the key file mcp/.agent-key (the words; mode 0600, gitignored);
//   3. none yet: a new key is generated into that file.
//
// The words are never printed or logged, nor put in any error message.

export type KeySource = "env" | "file" | "generated";

export type AgentKey = { source: KeySource; words: string[]; file: string };

/** BIP-39 mnemonic lengths. */
const WORD_COUNTS = new Set([12, 15, 18, 21, 24]);

const split = (raw: string) => raw.trim().split(/\s+/).filter((w) => w !== "");

function checkWords(words: string[], where: string): string[] {
  if (!WORD_COUNTS.has(words.length) || !words.every((w) => /^[a-z]+$/.test(w))) {
    // Never quote the content: only its shape.
    throw new Error(
      `${where} does not hold a mnemonic (expected 12 to 24 lowercase words, found ${words.length} words).`,
    );
  }
  return words;
}

function readKeyFile(file: string): string[] {
  // Keep it private even if it was created by hand with looser permissions.
  if ((statSync(file).mode & 0o077) !== 0) chmodSync(file, 0o600);
  return checkWords(split(readFileSync(file, "utf-8")), file);
}

const exists = (file: string) => {
  try {
    statSync(file);
    return true;
  } catch {
    return false;
  }
};

/**
 * The agent's key, by the precedence above. `generate` makes new words (the
 * SDK's `newMnemonic`); the file is created exclusively with mode 0600.
 */
export function resolveAgentKey(input: {
  envMnemonic: string | undefined;
  file: string;
  generate: () => string[];
}): AgentKey {
  const fromEnv = split(input.envMnemonic ?? "");
  if (fromEnv.length > 0) {
    return { source: "env", words: checkWords(fromEnv, "AGENT_MNEMONIC"), file: input.file };
  }
  if (exists(input.file)) return { source: "file", words: readKeyFile(input.file), file: input.file };
  const words = checkWords(input.generate(), "The generated key");
  try {
    writeFileSync(input.file, `${words.join(" ")}\n`, { mode: 0o600, flag: "wx" });
  } catch (error) {
    // Another process created it first: use that one.
    if ((error as NodeJS.ErrnoException).code === "EEXIST") {
      return { source: "file", words: readKeyFile(input.file), file: input.file };
    }
    throw error;
  }
  chmodSync(input.file, 0o600); // regardless of the umask
  return { source: "generated", words, file: input.file };
}
