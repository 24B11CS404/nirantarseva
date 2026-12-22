import {
  useCallback,
  useEffect,
  useMemo,
  useState,
  type ChangeEvent,
  type FormEvent,
} from "react";
import { useLiveQuery } from "dexie-react-hooks";
import {
  AUTH_EXPIRED_EVENT,
  getStoredSession,
  isSessionExpired,
  loginUser,
  logoutUser,
  markSessionExpired,
  registerUser,
} from "./auth";
import { db } from "./db";
import {
  claimUnclaimedPending,
  fetchMyApplications,
  flushOutbox,
  queueSubmission,
} from "./sync";
import {
  EMPTY_FORM_DATA,
  type AuthSession,
  type IncomeCertificateFormData,
  type OutboxRecord,
  type ServerApplication,
} from "./types";

const INCOME_SOURCES = [
  "Salaried",
  "Agriculture",
  "Business",
  "Self-Employed",
  "Daily Wage",
  "Other",
];

const PURPOSES = [
  "Scholarship",
  "Fee Reimbursement",
  "Ration Card",
  "Government Scheme",
  "Other",
];

const INPUT_CLASS =
  "w-full min-h-[46px] rounded-xl border border-[#171A3A]/15 bg-white px-3.5 py-2.5 text-base sm:text-sm text-[#171A3A] placeholder:text-[#171A3A]/35 transition focus:border-[#19B8D5] focus:outline-none focus:ring-2 focus:ring-[#19B8D5]/30";

function formatTime(iso: string): string {
  return new Date(iso).toLocaleString();
}

type StatusMeta = {
  label:
    | "Only on this phone"
    | "Sending"
    | "Received by Office"
    | "Needs Attention";
  cardClass: string;
  badgeClass: string;
  dotClass: string;
  helper: string;
};

function getStatusMeta(item: OutboxRecord): StatusMeta {
  if (item.status === "confirmed" && Boolean(item.receiptNumber)) {
    return {
      label: "Received by Office",
      cardClass: "border-[#19B8D5]/40 bg-[#A9F0E1]/25",
      badgeClass:
        "bg-[#A9F0E1] text-[#171A3A] ring-1 ring-inset ring-[#171A3A]/10",
      dotClass: "bg-[#0F766E]",
      helper: "Confirmed by the office server.",
    };
  }

  if (item.status === "syncing") {
    return {
      label: "Sending",
      cardClass: "border-[#19B8D5]/50 bg-[#19B8D5]/10",
      badgeClass: "bg-[#19B8D5] text-[#171A3A]",
      dotClass: "bg-[#171A3A] animate-pulse",
      helper: "Transmitting securely to the office server...",
    };
  }

  if (item.lastError) {
    return {
      label: "Needs Attention",
      cardClass: "border-[#FFB86B] bg-[#FFB86B]/20",
      badgeClass:
        "bg-[#FFB86B] text-[#171A3A] ring-1 ring-inset ring-[#171A3A]/15",
      dotClass: "bg-[#9A3412]",
      helper:
        "Still saved safely on this phone. It will retry automatically when online.",
    };
  }

  return {
    label: "Only on this phone",
    cardClass: "border-[#FFB86B]/80 bg-[#FFB86B]/15",
    badgeClass: "bg-[#FFB86B] text-[#171A3A]",
    dotClass: "bg-[#171A3A]/70",
    helper: "Saved on this device. It will sync automatically once connected.",
  };
}

type CheckIssue = {
  field: string;
  reason: string;
};

type CompletenessResult = {
  issues: CheckIssue[];
  draftSavedOnDevice: boolean;
  draftSavedAt: string | null;
};

function getCompletenessIssues(form: IncomeCertificateFormData): CheckIssue[] {
  const issues: CheckIssue[] = [];

  const fullName = form.applicant_name.trim();
  if (!fullName) {
    issues.push({ field: "Full Name", reason: "required" });
  } else if (fullName.length < 2) {
    issues.push({ field: "Full Name", reason: "must be at least 2 characters" });
  } else if (fullName.length > 200) {
    issues.push({
      field: "Full Name",
      reason: "must be 200 characters or fewer",
    });
  }

  const parentName = form.parent_or_spouse_name.trim();
  if (!parentName) {
    issues.push({ field: "Parent / Spouse Name", reason: "required" });
  } else if (parentName.length < 2) {
    issues.push({
      field: "Parent / Spouse Name",
      reason: "must be at least 2 characters",
    });
  } else if (parentName.length > 200) {
    issues.push({
      field: "Parent / Spouse Name",
      reason: "must be 200 characters or fewer",
    });
  }

  if (!form.date_of_birth) {
    issues.push({ field: "Date of Birth", reason: "required" });
  } else {
    const parsed = new Date(`${form.date_of_birth}T00:00:00`);
    const today = new Date();
    today.setHours(0, 0, 0, 0);
    if (Number.isNaN(parsed.getTime())) {
      issues.push({ field: "Date of Birth", reason: "enter a valid date" });
    } else if (parsed > today) {
      issues.push({
        field: "Date of Birth",
        reason: "cannot be in the future",
      });
    }
  }

  const district = form.district.trim();
  if (!district) {
    issues.push({ field: "District", reason: "required" });
  } else if (district.length < 2) {
    issues.push({ field: "District", reason: "must be at least 2 characters" });
  } else if (district.length > 120) {
    issues.push({
      field: "District",
      reason: "must be 120 characters or fewer",
    });
  }

  const address = form.address.trim();
  if (!address) {
    issues.push({ field: "Residential Address", reason: "required" });
  } else if (address.length < 5) {
    issues.push({
      field: "Residential Address",
      reason: "must be at least 5 characters",
    });
  } else if (address.length > 1000) {
    issues.push({
      field: "Residential Address",
      reason: "must be 1000 characters or fewer",
    });
  }

  const rawIncome = form.annual_income.trim();
  if (!rawIncome) {
    issues.push({ field: "Annual Income (INR)", reason: "required" });
  } else {
    const income = Number(rawIncome);
    if (!Number.isFinite(income) || income < 0) {
      issues.push({
        field: "Annual Income (INR)",
        reason: "enter a valid number of 0 or more",
      });
    } else if (income > 999999999999.99) {
      issues.push({
        field: "Annual Income (INR)",
        reason: "value is too large",
      });
    }
  }

  if (!form.income_source.trim()) {
    issues.push({ field: "Income Source", reason: "required" });
  }

  if (!form.purpose.trim()) {
    issues.push({ field: "Purpose", reason: "required" });
  }

  return issues;
}

type AppView = "home" | "apply" | "applications" | "outbox";
type FormStep = 1 | 2 | 3;
type AuthMode = "login" | "register";

const FORM_STEPS: { step: FormStep; label: string }[] = [
  { step: 1, label: "Personal" },
  { step: 2, label: "Income" },
  { step: 3, label: "Review & Submit" },
];

export function App() {
  const [session, setSession] = useState<AuthSession | null>(() => {
    const stored = getStoredSession();
    if (stored && isSessionExpired(stored)) {
      return markSessionExpired();
    }
    return stored;
  });
  const [activeView, setActiveView] = useState<AppView>("home");
  const [formStep, setFormStep] = useState<FormStep>(1);

  // Auth form state
  const [authMode, setAuthMode] = useState<AuthMode>("login");
  const [authFullName, setAuthFullName] = useState("");
  const [authMobile, setAuthMobile] = useState(
    () => getStoredSession()?.user.mobile_number ?? ""
  );
  const [authPassword, setAuthPassword] = useState("");
  const [authBusy, setAuthBusy] = useState(false);
  const [authError, setAuthError] = useState<string | null>(null);

  // Legacy unclaimed items choice
  const [hideUnclaimedPrompt, setHideUnclaimedPrompt] = useState(false);
  const [claimBusy, setClaimBusy] = useState(false);

  // Form & connectivity state
  const [form, setForm] = useState<IncomeCertificateFormData>(EMPTY_FORM_DATA);
  const [draftLoaded, setDraftLoaded] = useState(false);
  const [lastSavedAt, setLastSavedAt] = useState<string | null>(null);
  const [isOnline, setIsOnline] = useState<boolean>(navigator.onLine);
  const [isSubmitting, setIsSubmitting] = useState(false);
  const [formError, setFormError] = useState<string | null>(null);
  const [checkResult, setCheckResult] = useState<CompletenessResult | null>(null);

  // Dashboard server state
  const [serverApps, setServerApps] = useState<ServerApplication[]>([]);
  const [dashboardLoading, setDashboardLoading] = useState(false);
  const [dashboardError, setDashboardError] = useState<string | null>(null);

  const allOutboxItems = useLiveQuery(
    () => db.outbox.orderBy("createdAt").reverse().toArray(),
    []
  );

  const isAuthenticated = Boolean(
    session && session.token && !isSessionExpired(session)
  );
  const currentUserId = isAuthenticated ? session!.user.id : null;

  const userOutboxItems = useMemo(
    () =>
      (allOutboxItems ?? []).filter(
        (item) => currentUserId !== null && item.ownerUserId === currentUserId
      ),
    [allOutboxItems, currentUserId]
  );

  const unclaimedPendingItems = useMemo(
    () =>
      (allOutboxItems ?? []).filter(
        (item) => item.ownerUserId === undefined && item.status !== "confirmed"
      ),
    [allOutboxItems]
  );

  const totalPendingOnDevice = useMemo(
    () =>
      (allOutboxItems ?? []).filter((item) => item.status !== "confirmed").length,
    [allOutboxItems]
  );

  const draftHasContent = useMemo(
    () =>
      Boolean(
        form.applicant_name.trim() ||
          form.parent_or_spouse_name.trim() ||
          form.date_of_birth ||
          form.district.trim() ||
          form.address.trim() ||
          form.annual_income.trim()
      ),
    [form]
  );

  const refreshServerApplications = useCallback(async () => {
    if (!navigator.onLine) return;
    const current = getStoredSession();
    if (!current || isSessionExpired(current)) return;

    setDashboardLoading(true);
    setDashboardError(null);
    try {
      const rows = await fetchMyApplications();
      if (rows) {
        setServerApps(rows);
      }
    } catch (error) {
      setDashboardError(
        error instanceof Error
          ? error.message
          : "Could not refresh server applications."
      );
    } finally {
      setDashboardLoading(false);
    }
  }, []);

  // Restore autosaved draft from IndexedDB and listen for connectivity / auth expiry.
  useEffect(() => {
    let active = true;

    db.drafts
      .get("current")
      .then((record) => {
        if (!active) return;
        if (record) {
          setForm(record.data);
          setLastSavedAt(record.updatedAt);
        }
      })
      .finally(() => {
        if (active) setDraftLoaded(true);
      });

    const handleOnline = () => {
      setIsOnline(true);
      void flushOutbox().then(() => refreshServerApplications());
    };
    const handleOffline = () => {
      setIsOnline(false);
    };
    const handleAuthExpired = () => {
      const updated = getStoredSession();
      setSession(updated);
      if (updated?.user.mobile_number) {
        setAuthMobile(updated.user.mobile_number);
      }
      setAuthMode("login");
      setAuthPassword("");
    };

    window.addEventListener("online", handleOnline);
    window.addEventListener("offline", handleOffline);
    window.addEventListener(AUTH_EXPIRED_EVENT, handleAuthExpired);

    return () => {
      active = false;
      window.removeEventListener("online", handleOnline);
      window.removeEventListener("offline", handleOffline);
      window.removeEventListener(AUTH_EXPIRED_EVENT, handleAuthExpired);
    };
  }, [refreshServerApplications]);

  // Sync on app open / login when authenticated.
  useEffect(() => {
    if (!isAuthenticated) return;
    void flushOutbox().then(() => refreshServerApplications());
  }, [isAuthenticated, currentUserId, refreshServerApplications]);

  const handleAuthSubmit = async (event: FormEvent<HTMLFormElement>) => {
    event.preventDefault();
    setAuthError(null);

    if (!navigator.onLine) {
      setAuthError(
        "Internet is required for login or registration. After your first login, you stay logged in offline."
      );
      return;
    }

    setAuthBusy(true);
    try {
      const nextSession =
        authMode === "register"
          ? await registerUser({
              full_name: authFullName.trim(),
              mobile_number: authMobile.trim(),
              password: authPassword,
            })
          : await loginUser({
              mobile_number: authMobile.trim(),
              password: authPassword,
            });
      if (authMode === "register") {
  await logoutUser(nextSession.token);
  setAuthMode("login");
  setAuthPassword("");
  setAuthError("Account created. Please log in.");
  return;
}
setSession(nextSession);
      setAuthPassword("");
      setHideUnclaimedPrompt(false);
      setActiveView("home");
    } catch (error) {
      setAuthError(
        error instanceof Error ? error.message : "Authentication failed."
      );
    } finally {
      setAuthBusy(false);
    }
  };

  const handleLogout = async () => {
    await logoutUser(session?.token ?? null);
    setSession(null);
    setServerApps([]);
    setDashboardError(null);
    setAuthPassword("");
    setAuthError(null);
    setHideUnclaimedPrompt(false);
    setActiveView("home");
    setFormStep(1);
  };

  const handleClaimUnclaimed = async () => {
    if (currentUserId === null) return;
    setClaimBusy(true);
    try {
      await claimUnclaimedPending(currentUserId);
      setHideUnclaimedPrompt(true);
      void flushOutbox().then(() => refreshServerApplications());
    } finally {
      setClaimBusy(false);
    }
  };

  const updateField = (
    event: ChangeEvent<HTMLInputElement | HTMLTextAreaElement | HTMLSelectElement>
  ) => {
    const { name, value } = event.target;
    const next = { ...form, [name]: value };
    setForm(next);
    setFormError(null);

    if (!draftLoaded) return;

    const updatedAt = new Date().toISOString();
    setLastSavedAt(updatedAt);
    void db.drafts.put({
      id: "current",
      data: next,
      updatedAt,
    });

    if (checkResult) {
      setCheckResult({
        issues: getCompletenessIssues(next),
        draftSavedOnDevice: true,
        draftSavedAt: updatedAt,
      });
    }
  };

  const handleCompletenessCheck = async () => {
    const issues = getCompletenessIssues(form);
    const savedDraft = await db.drafts.get("current").catch(() => undefined);
    setCheckResult({
      issues,
      draftSavedOnDevice: Boolean(savedDraft),
      draftSavedAt: savedDraft?.updatedAt ?? null,
    });
  };

  const handleSubmit = async (event: FormEvent<HTMLFormElement>) => {
    event.preventDefault();
    setFormError(null);

    if (!session || !session.token || isSessionExpired(session)) {
      markSessionExpired();
      setFormError(
        "Your login expired. Your draft is still saved on this device — please log in again."
      );
      return;
    }

    const issues = getCompletenessIssues(form);
    if (issues.length > 0) {
      const savedDraft = await db.drafts.get("current").catch(() => undefined);
      setCheckResult({
        issues,
        draftSavedOnDevice: Boolean(savedDraft),
        draftSavedAt: savedDraft?.updatedAt ?? null,
      });
      setFormError("Please fix the missing information listed below before continuing.");
      return;
    }

    setIsSubmitting(true);
    try {
      await queueSubmission(
        {
          applicant_name: form.applicant_name.trim(),
          parent_or_spouse_name: form.parent_or_spouse_name.trim(),
          date_of_birth: form.date_of_birth,
          address: form.address.trim(),
          district: form.district.trim(),
          annual_income: Number(form.annual_income),
          income_source: form.income_source,
          purpose: form.purpose,
        },
        session.user.id
      );

      await db.drafts.delete("current");
      setForm(EMPTY_FORM_DATA);
      setLastSavedAt(null);
      setCheckResult(null);
      setFormStep(1);
      setActiveView("applications");

      // Attempt sync right away; if offline, it remains pending in IndexedDB.
      void flushOutbox().then(() => refreshServerApplications());
    } catch (error) {
      setFormError(
        error instanceof Error
          ? error.message
          : "Could not save application locally."
      );
    } finally {
      setIsSubmitting(false);
    }
  };

  // Merge confirmed applications from server + local IndexedDB (deduped internally by operation_id).
  const confirmedApplications = useMemo(() => {
    const byOpId = new Map<
      string,
      {
        operation_id: string;
        applicant_name: string;
        annual_income: number;
        district: string;
        purpose: string;
        receipt_number: string;
        received_at: string;
      }
    >();

    for (const app of serverApps) {
      byOpId.set(app.operation_id, {
        operation_id: app.operation_id,
        applicant_name: app.applicant_name,
        annual_income: app.annual_income,
        district: app.district,
        purpose: app.purpose,
        receipt_number: app.receipt_number,
        received_at: app.received_at,
      });
    }

    for (const item of userOutboxItems) {
      if (item.status === "confirmed" && item.receiptNumber) {
        if (!byOpId.has(item.operation_id)) {
          byOpId.set(item.operation_id, {
            operation_id: item.operation_id,
            applicant_name: item.payload.applicant_name,
            annual_income: item.payload.annual_income,
            district: item.payload.district,
            purpose: item.payload.purpose,
            receipt_number: item.receiptNumber,
            received_at: item.receivedAt ?? item.createdAt,
          });
        }
      }
    }

    return Array.from(byOpId.values()).sort((a, b) =>
      b.received_at.localeCompare(a.received_at)
    );
  }, [serverApps, userOutboxItems]);

  const userPendingItems = useMemo(
    () => userOutboxItems.filter((item) => item.status !== "confirmed"),
    [userOutboxItems]
  );

  const userAttentionCount = useMemo(
    () =>
      userPendingItems.filter(
        (item) => item.status === "pending" && Boolean(item.lastError)
      ).length,
    [userPendingItems]
  );

  const userOnlyOnPhoneCount = useMemo(
    () => userPendingItems.length - userAttentionCount,
    [userPendingItems, userAttentionCount]
  );

  const totalApplicationsCount =
    confirmedApplications.length + userPendingItems.length;

  const formattedSavedTime = lastSavedAt
    ? new Date(lastSavedAt).toLocaleTimeString([], {
        hour: "2-digit",
        minute: "2-digit",
      })
    : null;

  return (
    <div className="min-h-screen bg-[#F4F6FF] text-[#171A3A]">
      <header className="bg-[#171A3A] text-white shadow-md">
        <div className="mx-auto max-w-2xl px-4 pb-7 pt-5 sm:px-6 sm:pb-9 sm:pt-6">
          <div className="flex items-start justify-between gap-3">
            <div className="flex min-w-0 items-center gap-3">
              <div
                aria-hidden="true"
                className="flex h-10 w-10 shrink-0 items-center justify-center rounded-xl bg-[#5146E5] ring-1 ring-[#19B8D5]/50"
              >
                <svg
                  className="h-5 w-5 text-[#A9F0E1]"
                  viewBox="0 0 24 24"
                  fill="none"
                  stroke="currentColor"
                  strokeWidth="2.2"
                  strokeLinecap="round"
                  strokeLinejoin="round"
                >
                  <path d="M12 3l7 4v5c0 4.6-3 8.1-7 9-4-.9-7-4.4-7-9V7l7-4z" />
                  <path d="M9 12l2 2 4-4" stroke="#19B8D5" />
                </svg>
              </div>
              <div className="min-w-0">
                <p className="truncate text-lg font-bold tracking-tight text-white sm:text-xl">
                  Nirantar<span className="text-[#19B8D5]">Seva</span>
                </p>
                <p className="truncate text-xs text-white/75 sm:text-sm">
                  Services Without Interruption
                </p>
              </div>
            </div>

            <span
              className={`inline-flex shrink-0 items-center gap-1.5 rounded-full px-3 py-1.5 text-xs font-semibold ${
                isOnline
                  ? "bg-[#A9F0E1] text-[#171A3A]"
                  : "bg-[#FFB86B] text-[#171A3A]"
              }`}
            >
              <span
                className={`h-2 w-2 rounded-full ${
                  isOnline ? "bg-[#0F766E]" : "bg-[#9A3412]"
                }`}
              />
              {isOnline ? "Online" : "Offline"}
            </span>
          </div>

          <div className="mt-6 border-t border-white/10 pt-5">
            {isAuthenticated && session ? (
              <div className="flex flex-wrap items-center justify-between gap-3">
                <div className="min-w-0">
                  <h1 className="truncate text-2xl font-bold leading-tight tracking-tight text-white sm:text-3xl">
                    Welcome,{" "}
                    <span className="text-[#19B8D5]">
                      {session.user.full_name}
                    </span>
                  </h1>
                  <p className="mt-1 text-xs text-white/75 sm:text-sm">
                    Public Services, Even Without Internet.
                  </p>
                </div>
                <button
                  type="button"
                  onClick={() => void handleLogout()}
                  className="shrink-0 rounded-xl border border-white/25 px-3.5 py-2 text-xs font-semibold text-white transition hover:bg-white/15"
                >
                  Log Out
                </button>
              </div>
            ) : (
              <h1 className="text-2xl font-bold leading-tight tracking-tight text-white sm:text-3xl">
                Public Services,{" "}
                <span className="text-[#19B8D5]">Even Without Internet.</span>
              </h1>
            )}
          </div>
        </div>
      </header>

      <main className="mx-auto -mt-4 max-w-2xl space-y-5 px-4 pb-12 sm:px-6">
        {!isAuthenticated ? (
          <section className="rounded-2xl border border-[#171A3A]/10 bg-white p-5 shadow-sm sm:p-6">
            {session?.expired && (
              <div
                role="alert"
                className="mb-5 rounded-xl border border-[#FFB86B] bg-[#FFB86B]/25 p-4 text-xs text-[#171A3A]"
              >
                <p className="font-bold">Your login expired</p>
                <p className="mt-1">
                  {totalPendingOnDevice > 0
                    ? `${totalPendingOnDevice} pending application(s) are still saved safely on this phone. Log in again to resume syncing.`
                    : "Your saved draft is still on this phone. Log in again to continue."}
                </p>
              </div>
            )}

            {!session?.expired && totalPendingOnDevice > 0 && (
              <div className="mb-5 rounded-xl border border-[#FFB86B] bg-[#FFB86B]/20 p-4 text-xs text-[#171A3A]">
                <p className="font-bold">
                  {totalPendingOnDevice} pending application(s) saved on this
                  phone
                </p>
                <p className="mt-1">
                  Log in or register to review and sync them securely to your
                  account.
                </p>
              </div>
            )}

            <div className="mb-5 grid grid-cols-2 gap-1 rounded-xl bg-[#F4F6FF] p-1">
              <button
                type="button"
                onClick={() => {
                  setAuthMode("login");
                  setAuthError(null);
                }}
                className={`min-h-[42px] rounded-lg text-sm font-semibold transition ${
                  authMode === "login"
                    ? "bg-[#171A3A] text-white shadow-sm"
                    : "text-[#171A3A]/70 hover:text-[#171A3A]"
                }`}
              >
                Log In
              </button>
              <button
                type="button"
                onClick={() => {
                  setAuthMode("register");
                  setAuthError(null);
                }}
                className={`min-h-[42px] rounded-lg text-sm font-semibold transition ${
                  authMode === "register"
                    ? "bg-[#171A3A] text-white shadow-sm"
                    : "text-[#171A3A]/70 hover:text-[#171A3A]"
                }`}
              >
                Register
              </button>
            </div>

            <form onSubmit={handleAuthSubmit} className="space-y-4">
              {authMode === "register" && (
                <div>
                  <label
                    htmlFor="auth_full_name"
                    className="mb-1.5 block text-sm font-medium text-[#171A3A]"
                  >
                    Full Name
                  </label>
                  <input
                    id="auth_full_name"
                    type="text"
                    required
                    minLength={2}
                    value={authFullName}
                    onChange={(e) => setAuthFullName(e.target.value)}
                    placeholder="e.g. Asha Devi"
                    autoComplete="name"
                    className={INPUT_CLASS}
                  />
                </div>
              )}

              <div>
                <label
                  htmlFor="auth_mobile"
                  className="mb-1.5 block text-sm font-medium text-[#171A3A]"
                >
                  Mobile Number
                </label>
                <input
                  id="auth_mobile"
                  type="tel"
                  inputMode="tel"
                  required
                  minLength={10}
                  value={authMobile}
                  onChange={(e) => setAuthMobile(e.target.value)}
                  placeholder="10-digit mobile number"
                  autoComplete="tel"
                  className={INPUT_CLASS}
                />
              </div>

              <div>
                <label
                  htmlFor="auth_password"
                  className="mb-1.5 block text-sm font-medium text-[#171A3A]"
                >
                  Password
                </label>
                <input
                  id="auth_password"
                  type="password"
                  required
                  minLength={authMode === "register" ? 6 : 1}
                  value={authPassword}
                  onChange={(e) => setAuthPassword(e.target.value)}
                  placeholder={
                    authMode === "register"
                      ? "At least 6 characters"
                      : "Enter your password"
                  }
                  autoComplete={
                    authMode === "register" ? "new-password" : "current-password"
                  }
                  className={INPUT_CLASS}
                />
              </div>

              {authError && (
                <p
                  role="alert"
                  className="rounded-xl border border-[#FFB86B] bg-[#FFB86B]/25 px-3.5 py-2.5 text-sm font-medium text-[#171A3A]"
                >
                  {authError}
                </p>
              )}

              <button
                type="submit"
                disabled={authBusy}
                className="min-h-[48px] w-full rounded-xl bg-[#5146E5] px-5 py-3 text-base font-semibold text-white shadow-sm transition hover:bg-[#4338CA] focus:outline-none focus:ring-2 focus:ring-[#19B8D5] focus:ring-offset-2 disabled:opacity-60 sm:text-sm"
              >
                {authBusy
                  ? authMode === "register"
                    ? "Creating account..."
                    : "Logging in..."
                  : authMode === "register"
                    ? "Create Account"
                    : "Log In"}
              </button>
            </form>

            <p className="mt-4 text-center text-xs text-[#171A3A]/65">
              First login needs internet. After logging in, you stay logged in
              even when offline.
            </p>
          </section>
        ) : (
          <>
            {/* Unclaimed legacy pending applications prompt */}
            {unclaimedPendingItems.length > 0 && !hideUnclaimedPrompt && (
              <section
                role="region"
                aria-label="Unclaimed pending applications"
                className="rounded-2xl border border-[#FFB86B] bg-[#FFB86B]/20 p-5 shadow-sm"
              >
                <h2 className="text-sm font-bold text-[#171A3A]">
                  {unclaimedPendingItems.length} pending application(s) have no
                  owner yet
                </h2>
                <p className="mt-1.5 text-xs leading-relaxed text-[#171A3A]/85">
                  These were saved on this phone before login was added. Nothing
                  has been deleted. Do you want to claim them into{" "}
                  <strong>{session!.user.full_name}</strong>&apos;s account to
                  sync, or keep them unclaimed on this device?
                </p>
                <ul className="mt-3 space-y-1 text-xs text-[#171A3A]">
                  {unclaimedPendingItems.map((item) => (
                    <li
                      key={item.operation_id}
                      className="rounded-lg bg-white/75 px-3 py-2"
                    >
                      <strong>{item.payload.applicant_name}</strong> — ₹
                      {item.payload.annual_income.toLocaleString("en-IN")} (
                      {item.payload.purpose})
                    </li>
                  ))}
                </ul>
                <div className="mt-4 flex flex-col gap-2 sm:flex-row">
                  <button
                    type="button"
                    disabled={claimBusy}
                    onClick={() => void handleClaimUnclaimed()}
                    className="min-h-[44px] flex-1 rounded-xl bg-[#5146E5] px-4 py-2.5 text-xs font-semibold text-white transition hover:bg-[#4338CA] disabled:opacity-60"
                  >
                    {claimBusy
                      ? "Claiming..."
                      : "Claim & Sync to My Account"}
                  </button>
                  <button
                    type="button"
                    disabled={claimBusy}
                    onClick={() => setHideUnclaimedPrompt(true)}
                    className="min-h-[44px] rounded-xl border border-[#171A3A]/20 bg-white px-4 py-2.5 text-xs font-semibold text-[#171A3A] transition hover:bg-[#F4F6FF]"
                  >
                    Keep Unclaimed for Now
                  </button>
                </div>
              </section>
            )}

            {unclaimedPendingItems.length > 0 && hideUnclaimedPrompt && (
              <div className="flex flex-wrap items-center justify-between gap-2 rounded-xl border border-[#FFB86B]/80 bg-[#FFB86B]/15 px-4 py-2.5 text-xs text-[#171A3A]">
                <span>
                  {unclaimedPendingItems.length} unclaimed pending application(s)
                  kept safely on this phone.
                </span>
                <button
                  type="button"
                  onClick={() => setHideUnclaimedPrompt(false)}
                  className="font-semibold underline"
                >
                  Review
                </button>
              </div>
            )}

            {/* HOME VIEW */}
            {activeView === "home" && (
              <section className="space-y-4">
                <button
                  type="button"
                  onClick={() => {
                    setFormError(null);
                    setActiveView("apply");
                  }}
                  className="group w-full rounded-2xl border border-[#171A3A]/10 bg-white p-5 text-left shadow-sm transition hover:border-[#5146E5]/50 hover:shadow-md focus:outline-none focus:ring-2 focus:ring-[#19B8D5] sm:p-6"
                >
                  <div className="flex items-center gap-4">
                    <div
                      aria-hidden="true"
                      className="flex h-14 w-14 shrink-0 items-center justify-center rounded-2xl bg-[#5146E5] text-white shadow-sm"
                    >
                      <svg
                        className="h-7 w-7"
                        viewBox="0 0 24 24"
                        fill="none"
                        stroke="currentColor"
                        strokeWidth="2"
                        strokeLinecap="round"
                        strokeLinejoin="round"
                      >
                        <path d="M14 2H6a2 2 0 0 0-2 2v16a2 2 0 0 0 2 2h12a2 2 0 0 0 2-2V8z" />
                        <path d="M14 2v6h6" />
                        <path d="M12 18v-6" />
                        <path d="M9 15h6" />
                      </svg>
                    </div>
                    <div className="min-w-0 flex-1">
                      <div className="flex flex-wrap items-center justify-between gap-2">
                        <h2 className="text-lg font-bold text-[#171A3A]">
                          Apply for Income Certificate
                        </h2>
                        <span
                          className={`rounded-full px-3 py-1 text-xs font-bold ${
                            draftHasContent
                              ? "bg-[#19B8D5]/20 text-[#171A3A]"
                              : "bg-[#F4F6FF] text-[#171A3A]/75"
                          }`}
                        >
                          {draftHasContent ? "1 draft saved" : "3-step form"}
                        </span>
                      </div>
                      <p className="mt-1 text-sm text-[#171A3A]/70">
                        {draftHasContent
                          ? formattedSavedTime
                            ? `Continue your saved draft (last saved ${formattedSavedTime}).`
                            : "Continue your saved draft on this phone."
                          : "Start a new application. Autosaves on this phone."}
                      </p>
                    </div>
                    <span
                      aria-hidden="true"
                      className="text-xl font-semibold text-[#5146E5] transition group-hover:translate-x-0.5"
                    >
                      →
                    </span>
                  </div>
                </button>

                <button
                  type="button"
                  onClick={() => {
                    setActiveView("applications");
                    void refreshServerApplications();
                  }}
                  className="group w-full rounded-2xl border border-[#19B8D5]/40 bg-white p-5 text-left shadow-sm transition hover:border-[#19B8D5] hover:shadow-md focus:outline-none focus:ring-2 focus:ring-[#19B8D5] sm:p-6"
                >
                  <div className="flex items-center gap-4">
                    <div
                      aria-hidden="true"
                      className="flex h-14 w-14 shrink-0 items-center justify-center rounded-2xl bg-[#A9F0E1] text-[#171A3A]"
                    >
                      <svg
                        className="h-7 w-7"
                        viewBox="0 0 24 24"
                        fill="none"
                        stroke="currentColor"
                        strokeWidth="2"
                        strokeLinecap="round"
                        strokeLinejoin="round"
                      >
                        <path d="M9 11l3 3L22 4" />
                        <path d="M21 12v7a2 2 0 0 1-2 2H5a2 2 0 0 1-2-2V5a2 2 0 0 1 2-2h11" />
                      </svg>
                    </div>
                    <div className="min-w-0 flex-1">
                      <div className="flex flex-wrap items-center justify-between gap-2">
                        <h2 className="text-lg font-bold text-[#171A3A]">
                          My Applications
                        </h2>
                        <span className="rounded-full bg-[#A9F0E1] px-3 py-1 text-sm font-bold text-[#171A3A] ring-1 ring-inset ring-[#171A3A]/10">
                          {totalApplicationsCount}
                        </span>
                      </div>
                      <p className="mt-1 text-sm text-[#171A3A]/70">
                        {confirmedApplications.length} Received by Office ·{" "}
                        {userPendingItems.length} pending
                      </p>
                    </div>
                    <span
                      aria-hidden="true"
                      className="text-xl font-semibold text-[#19B8D5] transition group-hover:translate-x-0.5"
                    >
                      →
                    </span>
                  </div>
                </button>

                <button
                  type="button"
                  onClick={() => setActiveView("outbox")}
                  className="group w-full rounded-2xl border border-[#FFB86B]/80 bg-white p-5 text-left shadow-sm transition hover:border-[#FFB86B] hover:shadow-md focus:outline-none focus:ring-2 focus:ring-[#19B8D5] sm:p-6"
                >
                  <div className="flex items-center gap-4">
                    <div
                      aria-hidden="true"
                      className="flex h-14 w-14 shrink-0 items-center justify-center rounded-2xl bg-[#FFB86B] text-[#171A3A]"
                    >
                      <svg
                        className="h-7 w-7"
                        viewBox="0 0 24 24"
                        fill="none"
                        stroke="currentColor"
                        strokeWidth="2"
                        strokeLinecap="round"
                        strokeLinejoin="round"
                      >
                        <path d="M22 12h-6l-2 3h-4l-2-3H2" />
                        <path d="M5.45 5.11L2 12v6a2 2 0 0 0 2 2h16a2 2 0 0 0 2-2v-6l-3.45-6.89A2 2 0 0 0 16.76 4H7.24a2 2 0 0 0-1.79 1.11z" />
                      </svg>
                    </div>
                    <div className="min-w-0 flex-1">
                      <div className="flex flex-wrap items-center justify-between gap-2">
                        <h2 className="text-lg font-bold text-[#171A3A]">
                          Offline Outbox
                        </h2>
                        <span className="rounded-full bg-[#FFB86B] px-3 py-1 text-sm font-bold text-[#171A3A]">
                          {userPendingItems.length}
                        </span>
                      </div>
                      <p className="mt-1 text-sm text-[#171A3A]/70">
                        {userPendingItems.length === 0
                          ? "All caught up — nothing waiting on this phone."
                          : userAttentionCount > 0
                            ? `${userAttentionCount} Needs Attention · ${userOnlyOnPhoneCount} Only on this phone`
                            : "Waiting on this phone to sync when online."}
                      </p>
                    </div>
                    <span
                      aria-hidden="true"
                      className="text-xl font-semibold text-[#171A3A]/70 transition group-hover:translate-x-0.5"
                    >
                      →
                    </span>
                  </div>
                </button>
              </section>
            )}

            {/* APPLY VIEW (3-step form, NO application status list below) */}
            {activeView === "apply" && (
              <section className="rounded-2xl border border-[#171A3A]/10 bg-white p-5 shadow-sm sm:p-6">
                <div className="mb-4 flex flex-wrap items-center justify-between gap-2">
                  <button
                    type="button"
                    onClick={() => {
                      setFormError(null);
                      setActiveView("home");
                    }}
                    className="inline-flex min-h-[40px] items-center gap-1.5 rounded-xl bg-[#F4F6FF] px-3 py-2 text-xs font-semibold text-[#171A3A] transition hover:bg-[#19B8D5]/15"
                  >
                    ← Back
                  </button>
                  <span className="rounded-full bg-[#F4F6FF] px-2.5 py-1 text-xs font-medium text-[#171A3A]/75">
                    {formattedSavedTime
                      ? `Saved at ${formattedSavedTime}`
                      : "Autosave ready"}
                  </span>
                </div>

                <div className="mb-5 border-b border-[#171A3A]/10 pb-4">
                  <h2 className="text-lg font-bold text-[#171A3A]">
                    Income Certificate Form
                  </h2>

                  {/* 3-step stepper */}
                  <ol
                    aria-label="Form steps"
                    className="mt-4 grid grid-cols-3 gap-2"
                  >
                    {FORM_STEPS.map(({ step, label }) => {
                      const isCurrent = formStep === step;
                      const isDone = formStep > step;
                      return (
                        <li key={step}>
                          <button
                            type="button"
                            onClick={() => {
                              setFormError(null);
                              setFormStep(step);
                            }}
                            className={`flex w-full flex-col items-center gap-1.5 rounded-xl border px-2 py-2.5 text-center transition ${
                              isCurrent
                                ? "border-[#5146E5] bg-[#5146E5]/10 text-[#171A3A]"
                                : isDone
                                  ? "border-[#19B8D5]/50 bg-[#A9F0E1]/25 text-[#171A3A]"
                                  : "border-[#171A3A]/10 bg-[#F4F6FF]/60 text-[#171A3A]/65 hover:border-[#19B8D5]/50"
                            }`}
                          >
                            <span
                              className={`flex h-6 w-6 items-center justify-center rounded-full text-xs font-bold ${
                                isCurrent
                                  ? "bg-[#5146E5] text-white"
                                  : isDone
                                    ? "bg-[#19B8D5] text-[#171A3A]"
                                    : "bg-white text-[#171A3A]/70 ring-1 ring-[#171A3A]/15"
                              }`}
                            >
                              {isDone ? "✓" : step}
                            </span>
                            <span className="text-[11px] font-semibold leading-tight sm:text-xs">
                              {label}
                            </span>
                          </button>
                        </li>
                      );
                    })}
                  </ol>
                </div>

                <form onSubmit={handleSubmit} className="space-y-4">
                  {/* Step 1: Personal */}
                  {formStep === 1 && (
                    <div className="space-y-4">
                      <div className="grid grid-cols-1 gap-4 sm:grid-cols-2">
                        <div>
                          <label
                            htmlFor="applicant_name"
                            className="mb-1.5 block text-sm font-medium text-[#171A3A]"
                          >
                            Full Name
                          </label>
                          <input
                            id="applicant_name"
                            name="applicant_name"
                            type="text"
                            value={form.applicant_name}
                            onChange={updateField}
                            placeholder="e.g. Asha Devi"
                            className={INPUT_CLASS}
                          />
                        </div>

                        <div>
                          <label
                            htmlFor="parent_or_spouse_name"
                            className="mb-1.5 block text-sm font-medium text-[#171A3A]"
                          >
                            Parent / Spouse Name
                          </label>
                          <input
                            id="parent_or_spouse_name"
                            name="parent_or_spouse_name"
                            type="text"
                            value={form.parent_or_spouse_name}
                            onChange={updateField}
                            placeholder="e.g. Ramesh Kumar"
                            className={INPUT_CLASS}
                          />
                        </div>
                      </div>

                      <div className="grid grid-cols-1 gap-4 sm:grid-cols-2">
                        <div>
                          <label
                            htmlFor="date_of_birth"
                            className="mb-1.5 block text-sm font-medium text-[#171A3A]"
                          >
                            Date of Birth
                          </label>
                          <input
                            id="date_of_birth"
                            name="date_of_birth"
                            type="date"
                            value={form.date_of_birth}
                            onChange={updateField}
                            className={INPUT_CLASS}
                          />
                        </div>

                        <div>
                          <label
                            htmlFor="district"
                            className="mb-1.5 block text-sm font-medium text-[#171A3A]"
                          >
                            District
                          </label>
                          <input
                            id="district"
                            name="district"
                            type="text"
                            value={form.district}
                            onChange={updateField}
                            placeholder="e.g. Pune"
                            className={INPUT_CLASS}
                          />
                        </div>
                      </div>

                      <div>
                        <label
                          htmlFor="address"
                          className="mb-1.5 block text-sm font-medium text-[#171A3A]"
                        >
                          Residential Address
                        </label>
                        <textarea
                          id="address"
                          name="address"
                          rows={3}
                          value={form.address}
                          onChange={updateField}
                          placeholder="House number, street, locality, PIN code"
                          className={INPUT_CLASS}
                        />
                      </div>

                      <div className="flex flex-col gap-3 pt-2 sm:flex-row">
                        <button
                          type="button"
                          onClick={() => setActiveView("home")}
                          className="min-h-[48px] w-full rounded-xl border border-[#171A3A]/20 bg-white px-5 py-3 text-base font-semibold text-[#171A3A] transition hover:bg-[#F4F6FF] sm:w-auto sm:text-sm"
                        >
                          ← Back
                        </button>
                        <button
                          type="button"
                          onClick={() => {
                            setFormError(null);
                            setFormStep(2);
                          }}
                          className="min-h-[48px] w-full flex-1 rounded-xl bg-[#5146E5] px-5 py-3 text-base font-semibold text-white shadow-sm transition hover:bg-[#4338CA] focus:outline-none focus:ring-2 focus:ring-[#19B8D5] focus:ring-offset-2 sm:text-sm"
                        >
                          Next: Income →
                        </button>
                      </div>
                    </div>
                  )}

                  {/* Step 2: Income */}
                  {formStep === 2 && (
                    <div className="space-y-4">
                      <div>
                        <label
                          htmlFor="annual_income"
                          className="mb-1.5 block text-sm font-medium text-[#171A3A]"
                        >
                          Annual Income (INR)
                        </label>
                        <input
                          id="annual_income"
                          name="annual_income"
                          type="number"
                          inputMode="decimal"
                          min={0}
                          step="0.01"
                          value={form.annual_income}
                          onChange={updateField}
                          placeholder="180000"
                          className={INPUT_CLASS}
                        />
                      </div>

                      <div className="grid grid-cols-1 gap-4 sm:grid-cols-2">
                        <div>
                          <label
                            htmlFor="income_source"
                            className="mb-1.5 block text-sm font-medium text-[#171A3A]"
                          >
                            Income Source
                          </label>
                          <select
                            id="income_source"
                            name="income_source"
                            value={form.income_source}
                            onChange={updateField}
                            className={INPUT_CLASS}
                          >
                            {INCOME_SOURCES.map((source) => (
                              <option key={source} value={source}>
                                {source}
                              </option>
                            ))}
                          </select>
                        </div>

                        <div>
                          <label
                            htmlFor="purpose"
                            className="mb-1.5 block text-sm font-medium text-[#171A3A]"
                          >
                            Purpose
                          </label>
                          <select
                            id="purpose"
                            name="purpose"
                            value={form.purpose}
                            onChange={updateField}
                            className={INPUT_CLASS}
                          >
                            {PURPOSES.map((item) => (
                              <option key={item} value={item}>
                                {item}
                              </option>
                            ))}
                          </select>
                        </div>
                      </div>

                      <div className="flex flex-col gap-3 pt-2 sm:flex-row">
                        <button
                          type="button"
                          onClick={() => {
                            setFormError(null);
                            setFormStep(1);
                          }}
                          className="min-h-[48px] w-full rounded-xl border border-[#171A3A]/20 bg-white px-5 py-3 text-base font-semibold text-[#171A3A] transition hover:bg-[#F4F6FF] sm:w-auto sm:text-sm"
                        >
                          ← Back
                        </button>
                        <button
                          type="button"
                          onClick={() => {
                            setFormError(null);
                            setFormStep(3);
                          }}
                          className="min-h-[48px] w-full flex-1 rounded-xl bg-[#5146E5] px-5 py-3 text-base font-semibold text-white shadow-sm transition hover:bg-[#4338CA] focus:outline-none focus:ring-2 focus:ring-[#19B8D5] focus:ring-offset-2 sm:text-sm"
                        >
                          Next: Review &amp; Submit →
                        </button>
                      </div>
                    </div>
                  )}

                  {/* Step 3: Review & Submit */}
                  {formStep === 3 && (
                    <div className="space-y-4">
                      <div className="rounded-xl border border-[#171A3A]/10 bg-[#F4F6FF]/70 p-4">
                        <div className="mb-2 flex items-center justify-between gap-2">
                          <h3 className="text-sm font-bold text-[#171A3A]">
                            Personal Details
                          </h3>
                          <button
                            type="button"
                            onClick={() => setFormStep(1)}
                            className="text-xs font-semibold text-[#5146E5] underline"
                          >
                            Edit
                          </button>
                        </div>
                        <dl className="grid grid-cols-1 gap-2 text-xs sm:grid-cols-2">
                          <div>
                            <dt className="text-[#171A3A]/60">Full Name</dt>
                            <dd className="font-semibold text-[#171A3A]">
                              {form.applicant_name.trim() || "Not provided"}
                            </dd>
                          </div>
                          <div>
                            <dt className="text-[#171A3A]/60">
                              Parent / Spouse Name
                            </dt>
                            <dd className="font-semibold text-[#171A3A]">
                              {form.parent_or_spouse_name.trim() ||
                                "Not provided"}
                            </dd>
                          </div>
                          <div>
                            <dt className="text-[#171A3A]/60">Date of Birth</dt>
                            <dd className="font-semibold text-[#171A3A]">
                              {form.date_of_birth || "Not provided"}
                            </dd>
                          </div>
                          <div>
                            <dt className="text-[#171A3A]/60">District</dt>
                            <dd className="font-semibold text-[#171A3A]">
                              {form.district.trim() || "Not provided"}
                            </dd>
                          </div>
                          <div className="sm:col-span-2">
                            <dt className="text-[#171A3A]/60">
                              Residential Address
                            </dt>
                            <dd className="font-semibold text-[#171A3A]">
                              {form.address.trim() || "Not provided"}
                            </dd>
                          </div>
                        </dl>
                      </div>

                      <div className="rounded-xl border border-[#171A3A]/10 bg-[#F4F6FF]/70 p-4">
                        <div className="mb-2 flex items-center justify-between gap-2">
                          <h3 className="text-sm font-bold text-[#171A3A]">
                            Income Details
                          </h3>
                          <button
                            type="button"
                            onClick={() => setFormStep(2)}
                            className="text-xs font-semibold text-[#5146E5] underline"
                          >
                            Edit
                          </button>
                        </div>
                        <dl className="grid grid-cols-1 gap-2 text-xs sm:grid-cols-3">
                          <div>
                            <dt className="text-[#171A3A]/60">
                              Annual Income (INR)
                            </dt>
                            <dd className="font-semibold text-[#171A3A]">
                              {form.annual_income.trim()
                                ? `₹${Number(form.annual_income).toLocaleString(
                                    "en-IN"
                                  )}`
                                : "Not provided"}
                            </dd>
                          </div>
                          <div>
                            <dt className="text-[#171A3A]/60">Income Source</dt>
                            <dd className="font-semibold text-[#171A3A]">
                              {form.income_source}
                            </dd>
                          </div>
                          <div>
                            <dt className="text-[#171A3A]/60">Purpose</dt>
                            <dd className="font-semibold text-[#171A3A]">
                              {form.purpose}
                            </dd>
                          </div>
                        </dl>
                      </div>

                      {formError && (
                        <p
                          role="alert"
                          className="rounded-xl border border-[#FFB86B] bg-[#FFB86B]/25 px-3.5 py-2.5 text-sm font-medium text-[#171A3A]"
                        >
                          {formError}
                        </p>
                      )}

                      <div className="flex flex-col gap-3 pt-1 sm:flex-row">
                        <button
                          type="button"
                          onClick={() => {
                            setFormError(null);
                            setFormStep(2);
                          }}
                          className="min-h-[48px] w-full rounded-xl border border-[#171A3A]/20 bg-white px-4 py-3 text-base font-semibold text-[#171A3A] transition hover:bg-[#F4F6FF] sm:w-auto sm:text-sm"
                        >
                          ← Back
                        </button>
                        <button
                          type="button"
                          onClick={() => void handleCompletenessCheck()}
                          disabled={!draftLoaded}
                          className="min-h-[48px] w-full rounded-xl border-2 border-[#19B8D5] bg-white px-4 py-3 text-base font-semibold text-[#171A3A] transition hover:bg-[#19B8D5]/10 focus:outline-none focus:ring-2 focus:ring-[#19B8D5] focus:ring-offset-2 disabled:opacity-60 sm:w-auto sm:shrink-0 sm:text-sm"
                        >
                          Can I Go Home?
                        </button>
                        <button
                          type="submit"
                          disabled={isSubmitting || !draftLoaded}
                          className="min-h-[48px] w-full flex-1 rounded-xl bg-[#5146E5] px-5 py-3 text-base font-semibold text-white shadow-sm transition hover:bg-[#4338CA] focus:outline-none focus:ring-2 focus:ring-[#19B8D5] focus:ring-offset-2 disabled:opacity-60 sm:text-sm"
                        >
                          {isSubmitting ? "Saving..." : "Submit Application"}
                        </button>
                      </div>

                      {checkResult && (
                        <div
                          role="status"
                          aria-live="polite"
                          className={`rounded-xl border p-4 ${
                            checkResult.issues.length > 0
                              ? "border-[#FFB86B] bg-[#FFB86B]/20"
                              : "border-[#19B8D5]/50 bg-[#A9F0E1]/30"
                          }`}
                        >
                          <div className="flex flex-wrap items-center justify-between gap-2">
                            <h3 className="text-sm font-bold text-[#171A3A]">
                              {checkResult.issues.length > 0
                                ? "Missing Information"
                                : "Ready for Submission"}
                            </h3>
                            <span
                              className={`inline-flex items-center gap-1.5 rounded-full px-2.5 py-0.5 text-xs font-semibold ${
                                checkResult.issues.length > 0
                                  ? "bg-[#FFB86B] text-[#171A3A]"
                                  : "bg-[#A9F0E1] text-[#171A3A] ring-1 ring-inset ring-[#171A3A]/10"
                              }`}
                            >
                              <span
                                className={`h-1.5 w-1.5 rounded-full ${
                                  checkResult.issues.length > 0
                                    ? "bg-[#9A3412]"
                                    : "bg-[#0F766E]"
                                }`}
                              />
                              {checkResult.draftSavedOnDevice
                                ? "Draft saved on this device"
                                : "Draft not saved yet"}
                            </span>
                          </div>

                          <p className="mt-1.5 text-xs text-[#171A3A]/80">
                            {checkResult.draftSavedOnDevice &&
                            checkResult.draftSavedAt
                              ? `Last saved locally at ${new Date(
                                  checkResult.draftSavedAt
                                ).toLocaleTimeString([], {
                                  hour: "2-digit",
                                  minute: "2-digit",
                                })}.`
                              : "No draft is stored in this device's local storage yet — edit any field to autosave."}
                          </p>

                          {checkResult.issues.length > 0 ? (
                            <ul className="mt-3 list-disc space-y-1 pl-5 text-xs text-[#171A3A]">
                              {checkResult.issues.map((issue) => (
                                <li key={issue.field}>
                                  <strong>{issue.field}</strong> —{" "}
                                  {issue.reason}
                                </li>
                              ))}
                            </ul>
                          ) : (
                            <p className="mt-2.5 text-xs font-medium text-[#171A3A]">
                              All required fields look complete for this local
                              check. Tap <strong>Submit Application</strong>{" "}
                              when you are ready.
                            </p>
                          )}

                          <p className="mt-3 border-t border-[#171A3A]/10 pt-2.5 text-[11px] text-[#171A3A]/75">
                            Local check only. Receipt is confirmed only when an
                            entry in <strong>My Applications</strong> shows{" "}
                            <strong>Received by Office</strong> from the server.
                          </p>
                        </div>
                      )}
                    </div>
                  )}
                </form>
              </section>
            )}

            {/* MY APPLICATIONS VIEW (status lives here, NO Operation ID shown) */}
            {activeView === "applications" && (
              <section className="space-y-4">
                <div className="flex flex-wrap items-center justify-between gap-2">
                  <button
                    type="button"
                    onClick={() => setActiveView("home")}
                    className="inline-flex min-h-[40px] items-center gap-1.5 rounded-xl border border-[#171A3A]/10 bg-white px-3.5 py-2 text-xs font-semibold text-[#171A3A] shadow-sm transition hover:bg-[#19B8D5]/10"
                  >
                    ← Back to Home
                  </button>
                  <button
                    type="button"
                    disabled={!isOnline || dashboardLoading}
                    onClick={() =>
                      void flushOutbox().then(() => refreshServerApplications())
                    }
                    className="min-h-[40px] rounded-xl border border-[#19B8D5] bg-white px-3.5 py-2 text-xs font-semibold text-[#171A3A] shadow-sm transition hover:bg-[#19B8D5]/10 disabled:opacity-50"
                  >
                    {dashboardLoading ? "Refreshing..." : "Sync & Refresh"}
                  </button>
                </div>

                <div className="grid grid-cols-3 gap-2.5 sm:gap-3">
                  <div className="rounded-2xl border border-[#19B8D5]/40 bg-[#A9F0E1]/40 p-3.5 text-center sm:p-4">
                    <p className="text-2xl font-bold text-[#171A3A]">
                      {confirmedApplications.length}
                    </p>
                    <p className="mt-1 text-[11px] font-semibold leading-tight text-[#171A3A]/80 sm:text-xs">
                      Received by Office
                    </p>
                  </div>
                  <div className="rounded-2xl border border-[#FFB86B] bg-[#FFB86B]/25 p-3.5 text-center sm:p-4">
                    <p className="text-2xl font-bold text-[#171A3A]">
                      {userOnlyOnPhoneCount}
                    </p>
                    <p className="mt-1 text-[11px] font-semibold leading-tight text-[#171A3A]/80 sm:text-xs">
                      Only on this phone
                    </p>
                  </div>
                  <div className="rounded-2xl border border-[#FFB86B] bg-[#FFB86B]/40 p-3.5 text-center sm:p-4">
                    <p className="text-2xl font-bold text-[#171A3A]">
                      {userAttentionCount}
                    </p>
                    <p className="mt-1 text-[11px] font-semibold leading-tight text-[#171A3A]/80 sm:text-xs">
                      Needs Attention
                    </p>
                  </div>
                </div>

                <div className="rounded-2xl border border-[#171A3A]/10 bg-white p-5 shadow-sm sm:p-6">
                  <div className="mb-4">
                    <h2 className="text-base font-bold text-[#171A3A]">
                      My Applications
                    </h2>
                    <p className="text-xs text-[#171A3A]/60">
                      {isOnline
                        ? "Synced with your NirantarSeva account."
                        : "Offline view — showing saved records on this phone."}
                    </p>
                  </div>

                  {dashboardError && (
                    <p className="mb-4 rounded-xl border border-[#FFB86B] bg-[#FFB86B]/25 px-3 py-2 text-xs font-medium text-[#171A3A]">
                      {dashboardError}
                    </p>
                  )}

                  {userPendingItems.length === 0 &&
                  confirmedApplications.length === 0 ? (
                    <div className="rounded-xl bg-[#F4F6FF] p-6 text-center">
                      <p className="text-sm font-medium text-[#171A3A]">
                        No applications yet
                      </p>
                      <p className="mt-1 text-xs text-[#171A3A]/65">
                        Go back to Home and tap Apply for Income Certificate to
                        start.
                      </p>
                    </div>
                  ) : (
                    <ul className="space-y-3">
                      {userPendingItems.map((item) => {
                        const meta = getStatusMeta(item);
                        return (
                          <li
                            key={item.operation_id}
                            className={`rounded-xl border p-4 ${meta.cardClass}`}
                          >
                            <div className="flex flex-col gap-2 sm:flex-row sm:items-center sm:justify-between">
                              <p className="text-sm font-semibold text-[#171A3A]">
                                {item.payload.applicant_name} — ₹
                                {item.payload.annual_income.toLocaleString(
                                  "en-IN"
                                )}
                              </p>
                              <span
                                className={`inline-flex w-fit items-center gap-1.5 rounded-full px-3 py-1 text-xs font-bold ${meta.badgeClass}`}
                              >
                                <span
                                  className={`h-1.5 w-1.5 rounded-full ${meta.dotClass}`}
                                />
                                {meta.label}
                              </span>
                            </div>
                            <div className="mt-2 space-y-1 text-xs text-[#171A3A]/80">
                              <p>
                                {item.payload.district} · {item.payload.purpose}
                              </p>
                              <p>{meta.helper}</p>
                              {item.lastError && (
                                <p className="break-words font-medium text-[#7C2D12]">
                                  Last attempt: {item.lastError}
                                </p>
                              )}
                            </div>
                          </li>
                        );
                      })}

                      {confirmedApplications.map((app) => (
                        <li
                          key={app.operation_id}
                          className="rounded-xl border border-[#19B8D5]/40 bg-[#A9F0E1]/25 p-4"
                        >
                          <div className="flex flex-col gap-2 sm:flex-row sm:items-center sm:justify-between">
                            <p className="text-sm font-semibold text-[#171A3A]">
                              {app.applicant_name} — ₹
                              {Number(app.annual_income).toLocaleString("en-IN")}
                            </p>
                            <span className="inline-flex w-fit items-center gap-1.5 rounded-full bg-[#A9F0E1] px-3 py-1 text-xs font-bold text-[#171A3A] ring-1 ring-inset ring-[#171A3A]/10">
                              <span className="h-1.5 w-1.5 rounded-full bg-[#0F766E]" />
                              Received by Office
                            </span>
                          </div>
                          <div className="mt-2 space-y-1 text-xs text-[#171A3A]/80">
                            <p>
                              {app.district} · {app.purpose}
                            </p>
                            <p>
                              Receipt No:{" "}
                              <strong className="text-[#171A3A]">
                                {app.receipt_number}
                              </strong>
                            </p>
                            <p>Confirmed at: {formatTime(app.received_at)}</p>
                          </div>
                        </li>
                      ))}
                    </ul>
                  )}
                </div>
              </section>
            )}

            {/* OFFLINE OUTBOX VIEW (NO Operation ID shown) */}
            {activeView === "outbox" && (
              <section className="space-y-4">
                <div className="flex flex-wrap items-center justify-between gap-2">
                  <button
                    type="button"
                    onClick={() => setActiveView("home")}
                    className="inline-flex min-h-[40px] items-center gap-1.5 rounded-xl border border-[#171A3A]/10 bg-white px-3.5 py-2 text-xs font-semibold text-[#171A3A] shadow-sm transition hover:bg-[#19B8D5]/10"
                  >
                    ← Back to Home
                  </button>
                  <button
                    type="button"
                    disabled={!isOnline || userPendingItems.length === 0}
                    onClick={() =>
                      void flushOutbox().then(() => refreshServerApplications())
                    }
                    className="min-h-[40px] rounded-xl bg-[#5146E5] px-4 py-2 text-xs font-semibold text-white shadow-sm transition hover:bg-[#4338CA] disabled:opacity-50"
                  >
                    Sync Now
                  </button>
                </div>

                <div className="rounded-2xl border border-[#171A3A]/10 bg-white p-5 shadow-sm sm:p-6">
                  <div className="mb-4 flex items-center justify-between gap-2">
                    <div>
                      <h2 className="text-base font-bold text-[#171A3A]">
                        Offline Outbox
                      </h2>
                      <p className="text-xs text-[#171A3A]/60">
                        Applications saved on this phone waiting to sync with
                        the office.
                      </p>
                    </div>
                    <span className="rounded-full bg-[#FFB86B] px-3 py-1 text-xs font-bold text-[#171A3A]">
                      {userPendingItems.length}
                    </span>
                  </div>

                  {userPendingItems.length === 0 ? (
                    <div className="rounded-xl border border-[#19B8D5]/30 bg-[#A9F0E1]/25 p-6 text-center">
                      <p className="text-sm font-semibold text-[#171A3A]">
                        All caught up
                      </p>
                      <p className="mt-1 text-xs text-[#171A3A]/75">
                        No pending applications are waiting on this phone right
                        now.
                      </p>
                    </div>
                  ) : (
                    <ul className="space-y-3">
                      {userPendingItems.map((item) => {
                        const meta = getStatusMeta(item);
                        return (
                          <li
                            key={item.operation_id}
                            className={`rounded-xl border p-4 ${meta.cardClass}`}
                          >
                            <div className="flex flex-col gap-2 sm:flex-row sm:items-center sm:justify-between">
                              <p className="text-sm font-semibold text-[#171A3A]">
                                {item.payload.applicant_name} — ₹
                                {item.payload.annual_income.toLocaleString(
                                  "en-IN"
                                )}
                              </p>
                              <span
                                className={`inline-flex w-fit items-center gap-1.5 rounded-full px-3 py-1 text-xs font-bold ${meta.badgeClass}`}
                              >
                                <span
                                  className={`h-1.5 w-1.5 rounded-full ${meta.dotClass}`}
                                />
                                {meta.label}
                              </span>
                            </div>
                            <div className="mt-2 space-y-1 text-xs text-[#171A3A]/80">
                              <p>
                                {item.payload.district} · {item.payload.purpose}
                              </p>
                              <p>{meta.helper}</p>
                              <p>Saved on device: {formatTime(item.createdAt)}</p>
                              {item.lastError && (
                                <p className="break-words font-medium text-[#7C2D12]">
                                  Last attempt: {item.lastError}
                                </p>
                              )}
                            </div>
                          </li>
                        );
                      })}
                    </ul>
                  )}
                </div>
              </section>
            )}
          </>
        )}

        <footer className="pb-2 text-center text-xs text-[#171A3A]/55">
          NirantarSeva · Services Without Interruption
        </footer>
      </main>
    </div>
  );
}

export default App;
