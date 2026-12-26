import "dotenv/config";
import { eq, asc } from "drizzle-orm";
import { db, pool } from "./index";
import { admins, discountRules, upiAccounts, workshops } from "./schema";

const SAMPLE_WORKSHOPS = [
  {
    slug: "applied-genai-lab-reach27",
    title: "Applied GenAI & RAG Systems Lab",
    subtitle: "Build production retrieval-augmented generation pipelines with structured evals.",
    description:
      "A practical hands-on lab covering embeddings, hybrid vector retrieval, prompt evaluation harnesses, latency profiling, and safe tool-calling patterns for student developers.",
    format: "HANDS_ON" as const,
    difficulty: "Intermediate",
    banner_url: null,
    perks_json: [
      "Verified REACH'27 Participation Certificate",
      "Starter GitHub repository & evaluation datasets",
      "API credits sandbox for the lab session",
      "Direct Q&A with DCSE industry mentors",
    ],
    syllabus_json: [
      {
        title: "Module 1: Embeddings & Retrieval Foundations",
        duration: "60 min",
        topics: ["Chunking strategies", "Hybrid BM25 + dense vectors", "Reranking basics"],
      },
      {
        title: "Module 2: Tool Calling & Grounded Synthesis",
        duration: "60 min",
        topics: ["Schema-constrained outputs", "Citation verification", "Guardrails"],
      },
      {
        title: "Module 3: Automated Evals & Latency Profiling",
        duration: "60 min",
        topics: ["Golden datasets", "Faithfulness scoring", "Caching & streaming"],
      },
    ],
    prerequisites_json: [
      "Laptop with Python 3.11+ or Node.js 20+",
      "Basic familiarity with REST APIs and JSON",
    ],
    speaker_json: {
      name: "Karthik Raman",
      role: "Senior Applied AI Engineer",
      organization: "CSEA Alumni Network",
      bio: "Works on low-latency retrieval pipelines and production LLM evaluation systems.",
    },
    policies_json: [
      "Bring your college ID card and a charged laptop.",
      "Seats are held for 7 minutes during UPI checkout.",
      "Registration is non-refundable once approved unless cancelled by organizers.",
    ],
    coordinators_json: [
      { name: "Arun Prasad", phone: "+919876543210", whatsapp: "919876543210", role: "Lead Coordinator" },
      { name: "Meera Nair", phone: "+919876543211", whatsapp: "919876543211", role: "Student POC" },
    ],
    date: "2027-02-12",
    start_time: "09:30:00",
    end_time: "12:30:00",
    venue: "DCSE Turing Lab, Ground Floor, CEG",
    fee_paise: 49900,
    capacity: 60,
    status: "OPEN" as const,
  },
  {
    slug: "kubernetes-cloud-native-reach27",
    title: "Kubernetes & Cloud-Native Operations",
    subtitle: "Deploy resilient containers, autoscaling, and observability stacks end-to-end.",
    description:
      "Hands-on cloud-native operations workshop covering pods, deployments, health probes, ingress routing, horizontal autoscaling, and live Prometheus & Grafana observability.",
    format: "HANDS_ON" as const,
    difficulty: "Intermediate",
    banner_url: null,
    perks_json: [
      "Verified REACH'27 Participation Certificate",
      "Production Helm & manifest templates",
      "Debugging playbook for cluster incidents",
    ],
    syllabus_json: [
      {
        title: "Module 1: Containers to Pods & Deployments",
        duration: "60 min",
        topics: ["Multi-stage Docker builds", "Liveness & readiness probes", "Rolling updates"],
      },
      {
        title: "Module 2: Services, Ingress & HPA",
        duration: "60 min",
        topics: ["ClusterIP vs Ingress", "Resource limits", "Horizontal Pod Autoscaling"],
      },
      {
        title: "Module 3: Observability & Incident Drills",
        duration: "60 min",
        topics: ["Prometheus scraping", "Grafana dashboards", "CrashLoopBackOff triage"],
      },
    ],
    prerequisites_json: ["Laptop with Docker Desktop or Linux containers", "Basic CLI comfort"],
    speaker_json: {
      name: "Divya Subramanian",
      role: "Staff SRE",
      organization: "CloudScale Systems",
      bio: "Specializes in multi-region Kubernetes reliability and zero-downtime deployments.",
    },
    policies_json: [
      "Bring your college ID card and a charged laptop.",
      "Pre-pull workshop images before arriving if possible.",
    ],
    coordinators_json: [
      { name: "Vikram Selvam", phone: "+919876543212", whatsapp: "919876543212", role: "Lead Coordinator" },
    ],
    date: "2027-02-12",
    start_time: "11:00:00",
    end_time: "14:00:00",
    venue: "DCSE Seminar Hall 2, CEG",
    fee_paise: 59900,
    capacity: 50,
    status: "OPEN" as const,
  },
  {
    slug: "systems-rust-demo-reach27",
    title: "High-Throughput Systems in Rust",
    subtitle: "Memory safety, zero-cost abstractions, and async networking live demo.",
    description:
      "An afternoon deep-dive demo illustrating ownership, fearless concurrency, profiling flamegraphs, and Tokio async TCP services with live benchmarking.",
    format: "DEMO" as const,
    difficulty: "Beginner-Friendly",
    banner_url: null,
    perks_json: [
      "Verified REACH'27 Participation Certificate",
      "Annotated benchmark repository",
    ],
    syllabus_json: [
      {
        title: "Part 1: Ownership & Borrow Checker",
        duration: "75 min",
        topics: ["Stack vs heap safety", "Lifetimes by example", "Error handling with Result"],
      },
      {
        title: "Part 2: Async Tokio Server Benchmarks",
        duration: "75 min",
        topics: ["Zero-copy parsing", "Load testing comparisons", "Flamegraph walkthrough"],
      },
    ],
    prerequisites_json: ["Basic programming knowledge in any language"],
    speaker_json: {
      name: "Senthil Kumar",
      role: "Principal Systems Engineer",
      organization: "EdgeCore Labs",
      bio: "Builds high-frequency telemetry collectors and embedded Rust runtimes.",
    },
    policies_json: ["Bring your college ID card.", "No mandatory laptop required for demo track."],
    coordinators_json: [
      { name: "Priya Krishnan", phone: "+919876543213", whatsapp: "919876543213", role: "Student POC" },
    ],
    date: "2027-02-12",
    start_time: "14:30:00",
    end_time: "17:00:00",
    venue: "Vivekananda Auditorium Annex, CEG",
    fee_paise: 34900,
    capacity: 120,
    status: "OPEN" as const,
  },
];

export async function seedWorkshops() {
  const adminRows = await db
    .select({ admin_id: admins.admin_id, name: admins.name, privileged: admins.privileged })
    .from(admins)
    .orderBy(asc(admins.admin_id));

  const nonPrivAdmins = adminRows.filter((a) => !a.privileged);
  const owner1 = nonPrivAdmins[0]?.admin_id ?? adminRows[0]?.admin_id ?? null;
  const owner2 = nonPrivAdmins[1]?.admin_id ?? adminRows[1]?.admin_id ?? owner1;
  const owner3 = adminRows.find((a) => a.privileged)?.admin_id ?? owner1;

  // 1. Seed workshops idempotently by unique slug
  let insertedWorkshops = 0;
  for (const ws of SAMPLE_WORKSHOPS) {
    const res = await db
      .insert(workshops)
      .values(ws)
      .onConflictDoNothing({ target: workshops.slug })
      .returning({ id: workshops.id, slug: workshops.slug });
    insertedWorkshops += res.length;
  }

  const allWs = await db
    .select({ id: workshops.id, slug: workshops.slug })
    .from(workshops);
  const seededIds = allWs
    .filter((w) => SAMPLE_WORKSHOPS.some((s) => s.slug === w.slug))
    .map((w) => w.id);

  // 2. Deactivate legacy COMBO_WORKSHOPS rules non-destructively (single-workshop GROUP_SEATS policy)
  await db
    .update(discountRules)
    .set({ is_active: false })
    .where(eq(discountRules.rule_type, "COMBO_WORKSHOPS"));

  // Seed toggleable GROUP_SEATS bulk discount rule idempotently by name (applies to all workshops)
  const groupRuleName = "REACH'27 Group Offer (3+ Seats)";
  const existingRule = await db
    .select({ id: discountRules.id })
    .from(discountRules)
    .where(eq(discountRules.name, groupRuleName))
    .limit(1);

  let insertedRules = 0;
  if (existingRule.length === 0) {
    await db.insert(discountRules).values({
      name: groupRuleName,
      rule_type: "GROUP_SEATS",
      min_qty: 3,
      applicable_workshop_ids: [],
      discount_paise: 15000,
      fixed_bundle_price_paise: null,
      is_active: true,
    });
    insertedRules = 1;
  }

  // 3. Seed 3 test UPI accounts ('1', '2', '3') idempotently by unique upi_code
  const testUpis = [
    {
      upi_code: "1",
      owner_name: "Coordinator QR 1 (Dev)",
      owner_admin_id: owner1,
      upi_id: "reach27.qr1@okaxis",
      qr_image_url: "/csea-logo.png",
      channel: "ONLINE" as const,
      daily_txn_cap: 15,
      daily_amount_cap_paise: 4_000_000,
      status: "ACTIVE" as const,
    },
    {
      upi_code: "2",
      owner_name: "Coordinator QR 2 (Dev)",
      owner_admin_id: owner2,
      upi_id: "reach27.qr2@okhdfcbank",
      qr_image_url: "/csea-logo.png",
      channel: "ONLINE" as const,
      daily_txn_cap: 15,
      daily_amount_cap_paise: 4_000_000,
      status: "ACTIVE" as const,
    },
    {
      upi_code: "3",
      owner_name: "Coordinator QR 3 (Backup)",
      owner_admin_id: owner3,
      upi_id: "reach27.qr3@oksbi",
      qr_image_url: "/csea-logo.png",
      channel: "BOTH" as const,
      daily_txn_cap: 15,
      daily_amount_cap_paise: 4_000_000,
      status: "ACTIVE" as const,
    },
  ];

  let insertedUpis = 0;
  for (const upi of testUpis) {
    const res = await db
      .insert(upiAccounts)
      .values(upi)
      .onConflictDoNothing({ target: upiAccounts.upi_code })
      .returning({ id: upiAccounts.id });
    insertedUpis += res.length;
  }

  return {
    insertedWorkshops,
    insertedRules,
    insertedUpis,
    totalSeedWorkshops: seededIds.length,
  };
}

if (require.main === module) {
  seedWorkshops()
    .then((summary) => {
      console.log("Seed complete:", JSON.stringify(summary));
    })
    .catch((err) => {
      console.error("Seed failed:", err);
      process.exitCode = 1;
    })
    .finally(() => {
      void pool.end();
    });
}
