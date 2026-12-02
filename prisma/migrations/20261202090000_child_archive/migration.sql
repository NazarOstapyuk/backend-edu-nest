-- AlterTable
ALTER TABLE "Child" ADD COLUMN     "archiveReason" TEXT,
ADD COLUMN     "archivedAt" TIMESTAMP(3),
ADD COLUMN     "archivedById" TEXT;

-- CreateIndex
CREATE INDEX "Child_archivedAt_idx" ON "Child"("archivedAt");

-- AddForeignKey
ALTER TABLE "Child" ADD CONSTRAINT "Child_archivedById_fkey" FOREIGN KEY ("archivedById") REFERENCES "User"("id") ON DELETE RESTRICT ON UPDATE CASCADE;