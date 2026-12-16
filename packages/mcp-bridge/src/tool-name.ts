import { createHash } from "node:crypto";

const MAX_LENGTH = 128;
const HASH_LENGTH = 8;

/** One action of one provider. */
export interface ActionRef {
  /** The provider's app ID. */
  readonly appId: string;
  /** The action's name within the provider. */
  readonly action: string;
}

const slug = (text: string): string => text.replace(/[^A-Za-z0-9_-]/g, "_");

const plainName = ({ appId, action }: ActionRef): string =>
  `${slug(appId)}__${slug(action)}`;

function hashedName(ref: ActionRef): string {
  const hash = createHash("sha256")
    .update(`${ref.appId}\0${ref.action}`)
    .digest("hex")
    .slice(0, HASH_LENGTH);
  return `${plainName(ref).slice(0, MAX_LENGTH - HASH_LENGTH - 1)}_${hash}`;
}

/**
 * Names MCP tools for actions: `<app ID>__<action>`, with every character
 * outside `A-Z a-z 0-9 _ -` replaced by `_`, so `org.example.Mail` and
 * `send` give `org_example_Mail__send`. A name that is too long, or that two
 * actions share, instead gets `_` and the first 8 hex digits of the SHA-256
 * of `<app ID>\0<action>`, truncated to fit 128 characters. Actions whose
 * final names still clash are left out.
 *
 * @template R - The actions, with whatever else the caller keeps with them.
 * @param refs - The actions to name.
 * @returns Each tool name with its action, in the order of `refs`.
 */
export function nameTools<R extends ActionRef>(
  refs: readonly R[],
): Map<string, R> {
  const plainCounts = new Map<string, number>();
  for (const ref of refs) {
    const name = plainName(ref);
    plainCounts.set(name, (plainCounts.get(name) ?? 0) + 1);
  }
  const named = refs.map((ref) => {
    const plain = plainName(ref);
    const unique = plainCounts.get(plain) === 1 && plain.length <= MAX_LENGTH;
    return { name: unique ? plain : hashedName(ref), ref };
  });
  const finalCounts = new Map<string, number>();
  for (const { name } of named)
    finalCounts.set(name, (finalCounts.get(name) ?? 0) + 1);
  return new Map(
    named
      .filter(({ name }) => finalCounts.get(name) === 1)
      .map(({ name, ref }) => [name, ref]),
  );
}
