import { Inter } from "next/font/google";
import { Banner } from "fumadocs-ui/components/banner";
import type { ReactNode } from "react";
import { Provider } from "@/components/provider";
import { appDescription, appName, prototypeNotice } from "@/lib/shared";
import "./global.css";

const inter = Inter({
  subsets: ["latin"],
});

export const metadata = {
  title: {
    default: appName,
    template: `%s | ${appName}`,
  },
  description: appDescription,
};

export default function Layout({ children }: { children: ReactNode }) {
  return (
    <html lang="en" className={inter.className} suppressHydrationWarning>
      <body className="flex min-h-screen flex-col">
        <Provider>
          <Banner>{prototypeNotice}</Banner>
          {children}
        </Provider>
      </body>
    </html>
  );
}
