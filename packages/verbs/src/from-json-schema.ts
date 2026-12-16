import Ajv2020 from "ajv/dist/2020.js";
import type { ActionSchema } from "./define-action.ts";
import type { StandardJSONSchemaV1 } from "./standard-schema.ts";
import type { JsonObject, ObjectSchema } from "./types.ts";

let ajv: Ajv2020 | undefined;

/**
 * Wraps a raw JSON Schema 2020-12 object schema as an {@link ActionSchema},
 * validated with Ajv.
 *
 * @template T - The type the schema describes. It is not checked against the schema.
 * @param jsonSchema - The schema.
 * @returns The schema as an {@link ActionSchema}.
 * @throws When Ajv cannot compile the schema, a defect in the program.
 */
export function fromJsonSchema<T extends JsonObject = JsonObject>(
  jsonSchema: ObjectSchema,
): ActionSchema<T> {
  ajv ??= new Ajv2020({ strict: false, validateFormats: false, logger: false });
  const validate = ajv.compile<T>(jsonSchema);
  ajv.removeSchema(jsonSchema);
  const convert = ({ target }: StandardJSONSchemaV1.Options): ObjectSchema => {
    if (target !== "draft-2020-12")
      throw new TypeError(`fromJsonSchema cannot convert to ${target}`);
    return jsonSchema;
  };
  return {
    "~standard": {
      version: 1,
      vendor: "verbs",
      validate: (value) =>
        validate(value)
          ? { value }
          : {
              issues: (validate.errors ?? []).map((error) => ({
                message: error.message ?? "is invalid",
                path: error.instancePath
                  .split("/")
                  .slice(1)
                  .map((segment) =>
                    segment.replaceAll("~1", "/").replaceAll("~0", "~"),
                  ),
              })),
            },
      jsonSchema: { input: convert, output: convert },
    },
  };
}
