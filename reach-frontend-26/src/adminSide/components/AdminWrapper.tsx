import { Outlet } from "react-router-dom";

/**
 * Layout wrapper for admin and superadmin routes without the public Navbar or Footer.
 */
export function AdminWrapper() {
  return (
    <div className="relative min-h-screen min-w-0 w-full flex flex-col bg-[#0a0a0a]">
      <main className="relative z-10 flex-1 min-w-0 w-full flex flex-col">
        <Outlet />
      </main>
    </div>
  );
}
