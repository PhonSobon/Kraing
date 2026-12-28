import type { Metadata } from "next";
import type { ReactNode } from "react";
import { IconSprite } from "@/components/Icon";
import { NotifyProvider } from "@/components/notify";
import { THEME_SCRIPT } from "@/components/theme";
import "./globals.css";

export const metadata: Metadata = {
  title: { default: "ក្រាំង", template: "%s | ក្រាំង" },
  description: "Tools for making Khmer language data: handwriting, speech and license plates.",
};

export default function RootLayout({ children }: { children: ReactNode }) {
  return (
    // data-theme is set by THEME_SCRIPT before React starts, so the server's HTML differs from it on purpose
    <html lang="en" suppressHydrationWarning>
      <head>
        <script dangerouslySetInnerHTML={{ __html: THEME_SCRIPT }} />
      </head>
      <body>
        <IconSprite />
        <NotifyProvider>{children}</NotifyProvider>
      </body>
    </html>
  );
}
