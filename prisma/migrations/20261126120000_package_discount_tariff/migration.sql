
-- AlterTable
ALTER TABLE "PackageDiscount" ADD COLUMN     "tariffId" TEXT;

-- AddForeignKey
ALTER TABLE "PackageDiscount" ADD CONSTRAINT "PackageDiscount_tariffId_fkey" FOREIGN KEY ("tariffId") REFERENCES "Tariff"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

