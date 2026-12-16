import { createHash } from "node:crypto";

const MAX_LENGTH = 128;
const HASH_LENGTH = 8;

export interface ActionRef {
  readonly appId: string;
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
