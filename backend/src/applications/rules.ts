import type { DocumentType } from "../generated/prisma/enums.js";

export const DOCUMENT_TYPES: DocumentType[] = ["national_id", "id_selfie", "certificate", "business_license", "criminal_record", "proof_of_address", "agreement"];
export const SKILLS = ["windows_boot", "network_wifi", "printers", "office_email", "malware", "data_backup", "hardware"];
export const TOOLS = ["anydesk", "dorsandesk"];

export function requiredDocuments(onSite: boolean): DocumentType[] {
  return onSite ? ["national_id", "criminal_record", "proof_of_address", "agreement"] : ["national_id"]; // A-17
}

/** Item keys an admin can ask the applicant to fix: "profile" or "doc:<type>". */
export const REQUESTABLE_ITEMS = ["profile", ...DOCUMENT_TYPES.map((t) => `doc:${t}`)];
