-- CreateEnum
CREATE TYPE "ProfileBackground" AS ENUM ('STUDENT', 'PROFESSIONAL', 'RESEARCH');

-- CreateEnum
CREATE TYPE "EducationLevel" AS ENUM ('SSC', 'O_LEVEL', 'HSC', 'A_LEVEL', 'DIPLOMA', 'BACHELOR', 'MASTER', 'MBA', 'PHD');

-- CreateEnum
CREATE TYPE "ResultScale" AS ENUM ('CGPA_4', 'CGPA_5', 'PERCENTAGE', 'CLASS_DIVISION');

-- CreateEnum
CREATE TYPE "EmploymentType" AS ENUM ('FULL_TIME', 'PART_TIME', 'INTERNSHIP', 'FREELANCE', 'CONTRACT');

-- CreateEnum
CREATE TYPE "ProfileItemKind" AS ENUM ('CERTIFICATION', 'ACTIVITY', 'PUBLICATION');

-- CreateTable
CREATE TABLE "profiles" (
    "user_id" UUID NOT NULL,
    "background" "ProfileBackground" NOT NULL DEFAULT 'STUDENT',
    "full_name" VARCHAR(200) NOT NULL DEFAULT '',
    "headline" VARCHAR(200) NOT NULL DEFAULT '',
    "contact_email" VARCHAR(254) NOT NULL DEFAULT '',
    "phone" VARCHAR(200) NOT NULL DEFAULT '',
    "location" VARCHAR(200) NOT NULL DEFAULT '',
    "linkedin_url" VARCHAR(500) NOT NULL DEFAULT '',
    "github_url" VARCHAR(500) NOT NULL DEFAULT '',
    "summary" VARCHAR(3000) NOT NULL DEFAULT '',
    "achievements" TEXT NOT NULL DEFAULT '',
    "references_text" TEXT NOT NULL DEFAULT '',
    "hidden_sections" TEXT[] DEFAULT ARRAY[]::TEXT[],
    "version" INTEGER NOT NULL DEFAULT 1,
    "created_at" TIMESTAMPTZ(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updated_at" TIMESTAMPTZ(3) NOT NULL,

    CONSTRAINT "profiles_pkey" PRIMARY KEY ("user_id")
);

-- CreateTable
CREATE TABLE "education" (
    "id" UUID NOT NULL,
    "user_id" UUID NOT NULL,
    "level" "EducationLevel" NOT NULL DEFAULT 'BACHELOR',
    "institute" VARCHAR(200) NOT NULL DEFAULT '',
    "degree" VARCHAR(200) NOT NULL DEFAULT '',
    "major" VARCHAR(200) NOT NULL DEFAULT '',
    "passing_year" INTEGER,
    "result_scale" "ResultScale",
    "result_value" VARCHAR(40) NOT NULL DEFAULT '',
    "thesis" TEXT NOT NULL DEFAULT '',
    "sort_order" INTEGER NOT NULL,

    CONSTRAINT "education_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "experiences" (
    "id" UUID NOT NULL,
    "user_id" UUID NOT NULL,
    "company" VARCHAR(200) NOT NULL DEFAULT '',
    "role" VARCHAR(200) NOT NULL DEFAULT '',
    "employment_type" "EmploymentType" NOT NULL DEFAULT 'FULL_TIME',
    "location" VARCHAR(200) NOT NULL DEFAULT '',
    "start_month" DATE,
    "end_month" DATE,
    "is_current" BOOLEAN NOT NULL DEFAULT false,
    "description" VARCHAR(4000) NOT NULL DEFAULT '',
    "sort_order" INTEGER NOT NULL,

    CONSTRAINT "experiences_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "projects" (
    "id" UUID NOT NULL,
    "user_id" UUID NOT NULL,
    "name" VARCHAR(200) NOT NULL DEFAULT '',
    "tech_stack" VARCHAR(4000) NOT NULL DEFAULT '',
    "url" VARCHAR(500) NOT NULL DEFAULT '',
    "description" VARCHAR(4000) NOT NULL DEFAULT '',
    "sort_order" INTEGER NOT NULL,

    CONSTRAINT "projects_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "profile_items" (
    "id" UUID NOT NULL,
    "user_id" UUID NOT NULL,
    "kind" "ProfileItemKind" NOT NULL,
    "data" JSONB NOT NULL,
    "sort_order" INTEGER NOT NULL,

    CONSTRAINT "profile_items_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "profile_skills" (
    "id" UUID NOT NULL,
    "user_id" UUID NOT NULL,
    "name" VARCHAR(60) NOT NULL,
    "name_key" VARCHAR(60) NOT NULL,
    "sort_order" INTEGER NOT NULL,

    CONSTRAINT "profile_skills_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "profile_languages" (
    "id" UUID NOT NULL,
    "user_id" UUID NOT NULL,
    "label" VARCHAR(80) NOT NULL,
    "sort_order" INTEGER NOT NULL,

    CONSTRAINT "profile_languages_pkey" PRIMARY KEY ("id")
);

-- CreateIndex
CREATE INDEX "education_user_id_sort_order_idx" ON "education"("user_id", "sort_order");

-- CreateIndex
CREATE INDEX "experiences_user_id_sort_order_idx" ON "experiences"("user_id", "sort_order");

-- CreateIndex
CREATE INDEX "projects_user_id_sort_order_idx" ON "projects"("user_id", "sort_order");

-- CreateIndex
CREATE INDEX "profile_items_user_id_sort_order_idx" ON "profile_items"("user_id", "sort_order");

-- CreateIndex
CREATE INDEX "profile_skills_user_id_sort_order_idx" ON "profile_skills"("user_id", "sort_order");

-- CreateIndex
CREATE UNIQUE INDEX "profile_skills_user_id_name_key_key" ON "profile_skills"("user_id", "name_key");

-- CreateIndex
CREATE INDEX "profile_languages_user_id_sort_order_idx" ON "profile_languages"("user_id", "sort_order");

-- AddForeignKey
ALTER TABLE "profiles" ADD CONSTRAINT "profiles_user_id_fkey" FOREIGN KEY ("user_id") REFERENCES "users"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "education" ADD CONSTRAINT "education_user_id_fkey" FOREIGN KEY ("user_id") REFERENCES "users"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "experiences" ADD CONSTRAINT "experiences_user_id_fkey" FOREIGN KEY ("user_id") REFERENCES "users"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "projects" ADD CONSTRAINT "projects_user_id_fkey" FOREIGN KEY ("user_id") REFERENCES "users"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "profile_items" ADD CONSTRAINT "profile_items_user_id_fkey" FOREIGN KEY ("user_id") REFERENCES "users"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "profile_skills" ADD CONSTRAINT "profile_skills_user_id_fkey" FOREIGN KEY ("user_id") REFERENCES "users"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "profile_languages" ADD CONSTRAINT "profile_languages_user_id_fkey" FOREIGN KEY ("user_id") REFERENCES "users"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- CheckConstraints
ALTER TABLE "education" ADD CONSTRAINT "education_year_range" CHECK ("passing_year" IS NULL OR ("passing_year" >= 1950 AND "passing_year" <= 2100));

ALTER TABLE "experiences" ADD CONSTRAINT "experiences_dates_ordered" CHECK ("end_month" IS NULL OR "start_month" IS NULL OR "end_month" >= "start_month");
