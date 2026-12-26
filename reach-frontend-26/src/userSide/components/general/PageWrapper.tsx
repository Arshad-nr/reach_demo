import { useEffect } from "react";
import { Footer } from "./Footer";

interface PageWrapperProps {
  children: React.ReactNode;
  /** Extra mobile bottom spacing below Footer so fixed bottom CTAs never cover Footer links */
  footerBottomOffset?: boolean;
}

export function PageWrapper({ children, footerBottomOffset = false }: PageWrapperProps) {
  useEffect(() => {
    window.scrollTo({ top: 0, behavior: "smooth" });
  }, []);

  return (
    <div className="relative min-h-screen text-slate-100 flex flex-col justify-between">
      <main className="relative z-10 flex-1 flex flex-col">{children}</main>
      <div className={footerBottomOffset ? "pb-24 lg:pb-0" : undefined}>
        <Footer />
      </div>
    </div>
  );
}
