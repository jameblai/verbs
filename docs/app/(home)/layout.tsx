import { HomeLayout } from "fumadocs-ui/layouts/home";
import type { ReactNode } from "react";
import { homeLayoutOptions } from "@/lib/layout.shared";

export default function Layout({ children }: { children: ReactNode }) {
  return <HomeLayout {...homeLayoutOptions()}>{children}</HomeLayout>;
}
