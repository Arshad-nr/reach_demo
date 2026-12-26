import { Suspense, lazy } from "react";
import type { RouteObject } from "react-router-dom";
import { PageWrapper } from "../userSide/components/general/PageWrapper";

const Home = lazy(() =>
  import("../userSide/pages/Home").then((m) => ({ default: m.Home })),
);
const AboutPage = lazy(() =>
  import("../userSide/pages/AboutPage").then((m) => ({ default: m.AboutPage })),
);
const EventsPage = lazy(() =>
  import("../userSide/pages/EventsPage").then((m) => ({ default: m.EventsPage })),
);
const EventDetailPage = lazy(() =>
  import("../userSide/pages/EventDetailPage").then((m) => ({ default: m.EventDetailPage })),
);
const WorkshopsPage = lazy(() =>
  import("../userSide/pages/WorkshopsPage").then((m) => ({ default: m.WorkshopsPage })),
);
const WorkshopDetailPage = lazy(() =>
  import("../userSide/pages/WorkshopDetailPage").then((m) => ({ default: m.WorkshopDetailPage })),
);

function RouteFallback() {
  return (
    <div
      role="status"
      className="flex-1 min-h-[60vh] flex items-center justify-center font-body text-xs uppercase tracking-widest text-[var(--color-muted)]"
    >
      Loading...
    </div>
  );
}

function HomeRoute() {
  return (
    <PageWrapper>
      <Suspense fallback={<RouteFallback />}>
        <Home />
      </Suspense>
    </PageWrapper>
  );
}

function AboutRoute() {
  return (
    <PageWrapper>
      <Suspense fallback={<RouteFallback />}>
        <AboutPage />
      </Suspense>
    </PageWrapper>
  );
}

function EventsRoute() {
  return (
    <PageWrapper>
      <Suspense fallback={<RouteFallback />}>
        <EventsPage />
      </Suspense>
    </PageWrapper>
  );
}

function EventDetailRoute() {
  return (
    <PageWrapper>
      <Suspense fallback={<RouteFallback />}>
        <EventDetailPage />
      </Suspense>
    </PageWrapper>
  );
}

function WorkshopsRoute() {
  return (
    <PageWrapper>
      <Suspense fallback={<RouteFallback />}>
        <WorkshopsPage />
      </Suspense>
    </PageWrapper>
  );
}

function WorkshopDetailRoute() {
  return (
    <PageWrapper footerBottomOffset>
      <Suspense fallback={<RouteFallback />}>
        <WorkshopDetailPage />
      </Suspense>
    </PageWrapper>
  );
}

export const userRoutes: RouteObject[] = [
  { path: "/", element: <HomeRoute /> },
  { path: "/about", element: <AboutRoute /> },
  { path: "/events", element: <EventsRoute /> },
  { path: "/events/:event_id", element: <EventDetailRoute /> },
  { path: "/workshops", element: <WorkshopsRoute /> },
  { path: "/workshops/:slug", element: <WorkshopDetailRoute /> },
];
