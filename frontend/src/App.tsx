import { useEffect, useState, type ChangeEvent, type FormEvent } from "react";
import { useLiveQuery } from "dexie-react-hooks";
import { db } from "./db";
import { flushOutbox, queueSubmission } from "./sync";
import {
  EMPTY_FORM_DATA,
  type IncomeCertificateFormData,
  type OutboxRecord,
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
      badgeClass: "bg-[#A9F0E1] text-[#171A3A] ring-1 ring-inset ring-[#171A3A]/10",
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
      badgeClass: "bg-[#FFB86B] text-[#171A3A] ring-1 ring-inset ring-[#171A3A]/15",
      dotClass: "bg-[#9A3412]",
      helper: "Still saved safely on this phone. It will retry automatically when online.",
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
    issues.push({ field: "Full Name", reason: "must be 200 characters or fewer" });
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
    issues.push({ field: "District", reason: "must be 120 characters or fewer" });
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

export function App() {
  const [form, setForm] = useState<IncomeCertificateFormData>(EMPTY_FORM_DATA);
  const [draftLoaded, setDraftLoaded] = useState(false);
  const [lastSavedAt, setLastSavedAt] = useState<string | null>(null);
  const [isOnline, setIsOnline] = useState<boolean>(navigator.onLine);
  const [isSubmitting, setIsSubmitting] = useState(false);
  const [formError, setFormError] = useState<string | null>(null);
  const [checkResult, setCheckResult] = useState<CompletenessResult | null>(null);

  const outboxItems = useLiveQuery(
    () => db.outbox.orderBy("createdAt").reverse().toArray(),
    []
  );

  // Restore autosaved draft from IndexedDB and trigger sync on app open.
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

    void flushOutbox();

    const handleOnline = () => {
      setIsOnline(true);
      void flushOutbox();
    };
    const handleOffline = () => {
      setIsOnline(false);
    };

    window.addEventListener("online", handleOnline);
    window.addEventListener("offline", handleOffline);

    return () => {
      active = false;
      window.removeEventListener("online", handleOnline);
      window.removeEventListener("offline", handleOffline);
    };
  }, []);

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

    const annualIncome = Number(form.annual_income);
    if (!Number.isFinite(annualIncome) || annualIncome < 0) {
      setFormError("Please enter a valid non-negative annual income.");
      return;
    }

    setIsSubmitting(true);
    try {
      await queueSubmission({
        applicant_name: form.applicant_name.trim(),
        parent_or_spouse_name: form.parent_or_spouse_name.trim(),
        date_of_birth: form.date_of_birth,
        address: form.address.trim(),
        district: form.district.trim(),
        annual_income: annualIncome,
        income_source: form.income_source,
        purpose: form.purpose,
      });

      await db.drafts.delete("current");
      setForm(EMPTY_FORM_DATA);
      setLastSavedAt(null);
      setCheckResult(null);

      // Attempt sync right away; if offline, it remains pending in IndexedDB.
      void flushOutbox();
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
            <h1 className="text-2xl font-bold leading-tight tracking-tight text-white sm:text-3xl">
              Public Services,{" "}
              <span className="text-[#19B8D5]">Even Without Internet.</span>
            </h1>
            <p className="mt-2 text-sm leading-relaxed text-white/80">
              Apply for your Income Certificate anytime. Your draft autosaves on
              this phone and syncs automatically when you reconnect.
            </p>
          </div>
        </div>
      </header>

      <main className="mx-auto -mt-4 max-w-2xl space-y-6 px-4 pb-12 sm:px-6">
        <section className="rounded-2xl border border-[#171A3A]/10 bg-white p-5 shadow-sm sm:p-6">
          <div className="mb-5 flex flex-wrap items-center justify-between gap-2 border-b border-[#171A3A]/10 pb-3.5">
            <div className="flex items-center gap-2">
              <span
                aria-hidden="true"
                className="h-2.5 w-2.5 rounded-full bg-[#19B8D5]"
              />
              <h2 className="text-base font-semibold text-[#171A3A]">
                Income Certificate Form
              </h2>
            </div>
            <span className="rounded-full bg-[#F4F6FF] px-2.5 py-1 text-xs font-medium text-[#171A3A]/75">
              {lastSavedAt
                ? `Saved at ${new Date(lastSavedAt).toLocaleTimeString([], {
                    hour: "2-digit",
                    minute: "2-digit",
                  })}`
                : "Autosave ready"}
            </span>
          </div>

          <form onSubmit={handleSubmit} className="space-y-4">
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
                  required
                  minLength={2}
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
                  required
                  minLength={2}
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
                  required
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
                  required
                  minLength={2}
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
                required
                minLength={5}
                value={form.address}
                onChange={updateField}
                placeholder="House number, street, locality, PIN code"
                className={INPUT_CLASS}
              />
            </div>

            <div className="grid grid-cols-1 gap-4 sm:grid-cols-3">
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
                  required
                  value={form.annual_income}
                  onChange={updateField}
                  placeholder="180000"
                  className={INPUT_CLASS}
                />
              </div>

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
                  required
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
                  required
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

            {formError && (
              <p
                role="alert"
                className="rounded-xl border border-[#FFB86B] bg-[#FFB86B]/25 px-3.5 py-2.5 text-sm font-medium text-[#171A3A]"
              >
                {formError}
              </p>
            )}

            <div className="flex flex-col gap-3 sm:flex-row">
              <button
                type="button"
                onClick={() => void handleCompletenessCheck()}
                disabled={!draftLoaded}
                className="min-h-[48px] w-full rounded-xl border-2 border-[#19B8D5] bg-white px-5 py-3 text-base font-semibold text-[#171A3A] transition hover:bg-[#19B8D5]/10 focus:outline-none focus:ring-2 focus:ring-[#19B8D5] focus:ring-offset-2 active:scale-[0.99] disabled:cursor-not-allowed disabled:opacity-60 sm:w-auto sm:shrink-0 sm:text-sm"
              >
                Can I Go Home?
              </button>

              <button
                type="submit"
                disabled={isSubmitting || !draftLoaded}
                className="min-h-[48px] w-full flex-1 rounded-xl bg-[#5146E5] px-5 py-3 text-base font-semibold text-white shadow-sm transition hover:bg-[#4338CA] focus:outline-none focus:ring-2 focus:ring-[#19B8D5] focus:ring-offset-2 active:scale-[0.99] disabled:cursor-not-allowed disabled:opacity-60 sm:text-sm"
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
                  {checkResult.draftSavedOnDevice && checkResult.draftSavedAt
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
                        <strong>{issue.field}</strong> — {issue.reason}
                      </li>
                    ))}
                  </ul>
                ) : (
                  <p className="mt-2.5 text-xs font-medium text-[#171A3A]">
                    All required fields look complete for this local check. Tap{" "}
                    <strong>Submit Application</strong> when you are ready.
                  </p>
                )}

                <p className="mt-3 border-t border-[#171A3A]/10 pt-2.5 text-[11px] text-[#171A3A]/75">
                  Local check only. Receipt is confirmed only when an entry below
                  shows <strong>Received by Office</strong> from the server.
                </p>
              </div>
            )}
          </form>
        </section>

        {outboxItems && outboxItems.length > 0 && (
          <section className="rounded-2xl border border-[#171A3A]/10 bg-white p-5 shadow-sm sm:p-6">
            <div className="mb-4 flex items-center justify-between gap-2">
              <h2 className="text-base font-semibold text-[#171A3A]">
                Submission Status
              </h2>
              <span className="rounded-full bg-[#F4F6FF] px-2.5 py-0.5 text-xs font-semibold text-[#171A3A]/75">
                {outboxItems.length}
              </span>
            </div>

            <ul className="space-y-3">
              {outboxItems.map((item) => {
                const meta = getStatusMeta(item);
                const isConfirmed = meta.label === "Received by Office";

                return (
                  <li
                    key={item.operation_id}
                    className={`rounded-xl border p-4 ${meta.cardClass}`}
                  >
                    <div className="flex flex-col gap-2 sm:flex-row sm:items-center sm:justify-between">
                      <p className="text-sm font-semibold text-[#171A3A]">
                        {item.payload.applicant_name} — ₹
                        {item.payload.annual_income.toLocaleString("en-IN")}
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

                    <div className="mt-2.5 space-y-1 text-xs text-[#171A3A]/80">
                      <p className="break-all">
                        Operation ID:{" "}
                        <code className="rounded bg-white/70 px-1.5 py-0.5 font-mono text-[11px] text-[#171A3A]">
                          {item.operation_id}
                        </code>
                      </p>
                      {isConfirmed ? (
                        <>
                          <p>
                            Receipt No:{" "}
                            <strong className="text-[#171A3A]">
                              {item.receiptNumber}
                            </strong>
                          </p>
                          {item.receivedAt && (
                            <p>Confirmed at: {formatTime(item.receivedAt)}</p>
                          )}
                        </>
                      ) : (
                        <>
                          <p>{meta.helper}</p>
                          {item.lastError && (
                            <p className="break-words font-medium text-[#7C2D12]">
                              Last attempt: {item.lastError}
                            </p>
                          )}
                        </>
                      )}
                    </div>
                  </li>
                );
              })}
            </ul>
          </section>
        )}

        <footer className="pb-2 text-center text-xs text-[#171A3A]/55">
          NirantarSeva · Services Without Interruption
        </footer>
      </main>
    </div>
  );
}

export default App;
