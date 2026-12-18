import Link from "next/link";

const features = [
  {
    title: "Use local apps",
    details:
      "Assistants call actions in your Linux apps through the broker, with no cloud server or second sign-in.",
  },
  {
    title: "System prompts",
    details:
      "The broker asks you before an assistant connects to an app, and again before high-risk actions run.",
  },
  {
    title: "Shared across clients",
    details:
      "Expose actions once with @useverbs/sdk for AI assistants and shell scripts.",
  },
] as const;

export default function HomePage() {
  return (
    <div className="flex flex-1 flex-col">
      <section className="mx-auto flex w-full max-w-5xl flex-1 flex-col items-center gap-10 px-6 py-16 md:flex-row md:py-24">
        <div className="flex-1 text-center md:text-start">
          <p className="mb-3 text-sm font-medium text-fd-muted-foreground">
            Verbs
          </p>
          <h1 className="text-4xl font-semibold text-balance md:text-5xl">
            Let AI assistants use your Linux apps
          </h1>
          <p className="mt-4 text-lg text-pretty text-fd-muted-foreground">
            Connect assistants and scripts to desktop apps with type-safe
            actions.
          </p>
          <div className="mt-8 flex flex-wrap justify-center gap-3 md:justify-start">
            <Link
              href="/start"
              className="rounded-lg bg-fd-primary px-4 py-2 text-sm font-medium text-fd-primary-foreground"
            >
              Get started
            </Link>
            <Link
              href="/build/providers"
              className="rounded-lg border bg-fd-secondary px-4 py-2 text-sm font-medium"
            >
              Build a provider
            </Link>
          </div>
        </div>
        <img
          src="/screenshots/call-prompt.png"
          width={960}
          height={1320}
          alt="Call prompt asking whether to allow Claude to use Send email in Mail, showing the provider description, exact arguments and client reason"
          className="h-auto w-[260px] max-w-full rounded-lg border shadow-lg"
        />
      </section>
      <section className="mx-auto grid w-full max-w-5xl gap-4 px-6 pb-16 md:grid-cols-3">
        {features.map((feature) => (
          <article
            key={feature.title}
            className="rounded-xl border bg-fd-card p-5"
          >
            <h2 className="font-semibold">{feature.title}</h2>
            <p className="mt-2 text-sm text-pretty text-fd-muted-foreground">
              {feature.details}
            </p>
          </article>
        ))}
      </section>
    </div>
  );
}
