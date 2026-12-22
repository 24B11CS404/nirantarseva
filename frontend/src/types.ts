export interface IncomeCertificateFormData {
  applicant_name: string;
  parent_or_spouse_name: string;
  date_of_birth: string;
  address: string;
  district: string;
  annual_income: string;
  income_source: string;
  purpose: string;
}

export interface IncomeCertificatePayload {
  applicant_name: string;
  parent_or_spouse_name: string;
  date_of_birth: string;
  address: string;
  district: string;
  annual_income: number;
  income_source: string;
  purpose: string;
}

export interface DraftRecord {
  id: "current";
  data: IncomeCertificateFormData;
  updatedAt: string;
}

export type OutboxStatus = "pending" | "syncing" | "confirmed";

export interface OutboxRecord {
  operation_id: string;
  ownerUserId?: number;
  payload: IncomeCertificatePayload;
  status: OutboxStatus;
  attempts: number;
  createdAt: string;
  lastError?: string;
  receiptNumber?: string;
  receivedAt?: string;
}

export interface SyncResponse {
  status: "confirmed";
  message: "Received by Office";
  operation_id: string;
  receipt_number: string;
  received_at: string;
  duplicate: boolean;
}

export interface UserProfile {
  id: number;
  full_name: string;
  mobile_number: string;
  created_at: string;
}

export interface AuthResponse {
  token: string;
  token_type: "bearer";
  expires_at: string;
  user: UserProfile;
}

export interface AuthSession {
  token: string | null;
  user: UserProfile;
  expiresAt: string;
  expired: boolean;
}

export interface ServerApplication {
  id: number;
  operation_id: string;
  receipt_number: string;
  applicant_name: string;
  parent_or_spouse_name: string;
  date_of_birth: string;
  address: string;
  district: string;
  annual_income: number;
  income_source: string;
  purpose: string;
  received_at: string;
}

export const EMPTY_FORM_DATA: IncomeCertificateFormData = {
  applicant_name: "",
  parent_or_spouse_name: "",
  date_of_birth: "",
  address: "",
  district: "",
  annual_income: "",
  income_source: "Salaried",
  purpose: "Scholarship",
};
