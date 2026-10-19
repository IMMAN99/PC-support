-- CreateEnum
CREATE TYPE "ApplicationStatus" AS ENUM ('contact_unverified', 'draft', 'submitted', 'under_review', 'info_requested', 'approved', 'rejected', 'suspended', 'revoked', 'withdrawn');

-- CreateEnum
CREATE TYPE "DocumentType" AS ENUM ('national_id', 'id_selfie', 'certificate', 'business_license', 'criminal_record', 'proof_of_address', 'agreement');

-- AlterTable
ALTER TABLE "user" ADD COLUMN     "phoneNumber" TEXT,
ADD COLUMN     "phoneNumberVerified" BOOLEAN;

-- CreateTable
CREATE TABLE "technician_application" (
    "id" TEXT NOT NULL,
    "userId" TEXT NOT NULL,
    "status" "ApplicationStatus" NOT NULL DEFAULT 'contact_unverified',
    "submittedAt" TIMESTAMP(3),
    "decidedAt" TIMESTAMP(3),
    "decidedById" TEXT,
    "decisionReason" TEXT,
    "requestedItems" TEXT[] DEFAULT ARRAY[]::TEXT[],
    "requestMessage" TEXT,
    "interviewAt" TIMESTAMP(3),
    "interviewOutcome" TEXT,
    "interviewNotes" TEXT,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updatedAt" TIMESTAMP(3) NOT NULL,

    CONSTRAINT "technician_application_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "technician_profile" (
    "userId" TEXT NOT NULL,
    "skills" TEXT[] DEFAULT ARRAY[]::TEXT[],
    "tools" TEXT[] DEFAULT ARRAY[]::TEXT[],
    "yearsExperience" INTEGER,
    "workHistory" TEXT,
    "onSite" BOOLEAN NOT NULL DEFAULT false,
    "serviceArea" TEXT,
    "preferredHours" TEXT,
    "languages" TEXT[] DEFAULT ARRAY[]::TEXT[],
    "bio" TEXT,
    "updatedAt" TIMESTAMP(3) NOT NULL,

    CONSTRAINT "technician_profile_pkey" PRIMARY KEY ("userId")
);

-- CreateTable
CREATE TABLE "technician_document" (
    "id" TEXT NOT NULL,
    "userId" TEXT NOT NULL,
    "type" "DocumentType" NOT NULL,
    "storedName" TEXT NOT NULL,
    "originalName" TEXT NOT NULL,
    "mimeType" TEXT NOT NULL,
    "size" INTEGER NOT NULL,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "deletedAt" TIMESTAMP(3),

    CONSTRAINT "technician_document_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "declaration_acceptance" (
    "id" TEXT NOT NULL,
    "userId" TEXT NOT NULL,
    "key" TEXT NOT NULL,
    "version" TEXT NOT NULL,
    "acceptedAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "declaration_acceptance_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "application_note" (
    "id" TEXT NOT NULL,
    "applicationId" TEXT NOT NULL,
    "authorId" TEXT NOT NULL,
    "body" TEXT NOT NULL,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "application_note_pkey" PRIMARY KEY ("id")
);

-- CreateIndex
CREATE UNIQUE INDEX "technician_application_userId_key" ON "technician_application"("userId");

-- CreateIndex
CREATE INDEX "technician_application_status_idx" ON "technician_application"("status");

-- CreateIndex
CREATE UNIQUE INDEX "technician_document_storedName_key" ON "technician_document"("storedName");

-- CreateIndex
CREATE INDEX "technician_document_userId_idx" ON "technician_document"("userId");

-- CreateIndex
CREATE INDEX "declaration_acceptance_userId_idx" ON "declaration_acceptance"("userId");

-- CreateIndex
CREATE UNIQUE INDEX "user_phoneNumber_key" ON "user"("phoneNumber");

-- AddForeignKey
ALTER TABLE "application_note" ADD CONSTRAINT "application_note_applicationId_fkey" FOREIGN KEY ("applicationId") REFERENCES "technician_application"("id") ON DELETE CASCADE ON UPDATE CASCADE;

