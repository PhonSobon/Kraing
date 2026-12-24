"use client";
// The sign-in pages (/login, /change-password): a sample of each tool with a short introduction on one side, the form card on
// the other, the Light / System / Dark switch at the top. On a phone only the form is shown.
import Link from "next/link";
import { useEffect, type ReactNode } from "react";
import { HandwritingSample, SpeechSample } from "./Book";
import { Icon } from "./Icon";
import { BrandName, Logo } from "./Logo";
import { ThemeSwitch } from "./theme";

export function AuthLayout({ children }: { children: ReactNode }) {
  useEffect(() => {
    document.body.classList.add("auth-body");
    return () => document.body.classList.remove("auth-body");
  }, []);
  return (
    <div className="auth">
      <div className="auth-stage">
        <div className="auth-sheet black"><SpeechSample /></div>
        <div className="auth-sheet white"><HandwritingSample /></div>
        <div className="auth-copy">
          <h2>Khmer voices and handwriting, turned into data you can train on.</h2>
          <ul>
            <li><Icon name="recognize" /> Speech: a model on this computer writes the first text</li>
            <li><Icon name="file" /> Handwriting: Claude finds and reads every line</li>
            <li><Icon name="shield" /> People check everything before it is used</li>
          </ul>
        </div>
      </div>
      <div className="auth-side">
        <div className="auth-top">
          <Link className="auth-brand" href="/"><Logo /><BrandName /></Link>
          <div className="auth-top-r"><Link className="auth-home" href="/">Home</Link><ThemeSwitch /></div>
        </div>
        <div className="auth-center">{children}</div>
        <p className="auth-foot">Your recordings and photos stay on this computer or server, except what you choose to send.</p>
      </div>
    </div>
  );
}
