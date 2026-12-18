export function casesHandled(unexpectedCase: never): never {
  throw new Error(`unhandled case: ${JSON.stringify(unexpectedCase)}`);
}
