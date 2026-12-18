import { render } from "pele";
import { useId } from "react";

export function Mermaid({ chart }: { chart: string }) {
  const idPrefix = `diagram${useId().replaceAll(/[^A-Za-z0-9_-]/g, "")}`;
  const { svg } = render(chart, { idPrefix });

  return (
    <figure
      className="my-6 max-w-full"
      dangerouslySetInnerHTML={{ __html: svg }}
    />
  );
}
