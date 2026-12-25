"use client";
// The address of Kraing itself: to the tools, or to the sign-in page.
import { useEffect } from "react";
import { useRouter } from "next/navigation";
import { getJson } from "@/lib/api";
import type { Me } from "@/lib/types";

export default function Start() {
  const router = useRouter();
  useEffect(() => {
    getJson<{ user: Me | null }>("/api/auth/me").then(j => j.user, () => null)
      .then(u => router.replace(!u ? "/login" : u.must_change ? "/change-password" : "/tools"));
  }, [router]);
  return null;
}
