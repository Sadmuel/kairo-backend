-- AlterTable
ALTER TABLE "TimeBlockTemplate" ADD COLUMN     "activeFrom" DATE,
ADD COLUMN     "todoTitles" TEXT[] DEFAULT ARRAY[]::TEXT[];
