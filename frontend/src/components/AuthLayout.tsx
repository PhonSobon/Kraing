// The sign-in pages (/login, /change-password): the logo and the form, nothing else.
import Link from "next/link";
import type { ReactNode } from "react";
import { BrandName, Logo } from "./Logo";

export function AuthLayout({ children }: { children: ReactNode }) {
  return (
    <main className="auth">
      <Link className="auth-brand" href="/" aria-label="Kraing home"><Logo /><BrandName /></Link>
      {children}
    </main>
  );
}
