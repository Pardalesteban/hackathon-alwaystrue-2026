import { bundledBlueprint } from "./blueprint.generated.js";

// The on-chain blueprint (CIP-57), bundled in at build time from
// ../blueprint/plutus.json by scripts/bundle-blueprint.mjs. It is the only
// input this package takes from the on-chain component. No Node-only
// dependencies: safe in a browser bundle.

/** Plutus language version the on-chain validators are compiled to. */
export const LANGUAGE_VERSION = "V3" as const;

/**
 * Shape of the CIP-57 blueprint produced by the on-chain `aiken build`. Only
 * the fields this library reads are named; the index signatures tolerate the
 * other fields a real plutus.json carries (preamble, redeemer, datum, ...).
 */
export type Blueprint = {
  validators: { title: string; compiledCode: string; [key: string]: unknown }[];
  [key: string]: unknown;
};

/**
 * The compiled code of the validator whose title ends in `suffix`
 * ("<validator>.<purpose>"), whatever module (file) it lives in.
 */
export function findValidator(blueprint: Blueprint, suffix: string): string {
  const validator = blueprint.validators.find(
    (v) => v.title === suffix || v.title.endsWith(`.${suffix}`),
  );
  if (!validator) {
    const known = blueprint.validators.map((v) => v.title).join(", ");
    throw new Error(`Validator "${suffix}" not found in blueprint. Available: ${known}`);
  }
  return validator.compiledCode;
}

/** The blueprint inlined at build time, or null if none was bundled. */
export { bundledBlueprint };

/** Whether a blueprint was bundled into this build. */
export function hasBundledBlueprint(): boolean {
  return bundledBlueprint !== null;
}

/**
 * The bundled blueprint. Throws if none was bundled: build the on-chain
 * component, then this one.
 */
export function requireBlueprint(): Blueprint {
  if (bundledBlueprint === null) {
    throw new Error(
      "No blueprint was bundled into this build. Build the on-chain component " +
        "(its `just build` writes ../blueprint/plutus.json), then run the " +
        "off-chain `just build`.",
    );
  }
  return bundledBlueprint;
}
