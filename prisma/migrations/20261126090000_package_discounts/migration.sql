-- CreateEnum
CREATE TYPE "PackageDiscountType" AS ENUM ('custom_price', 'discount_percent', 'discount_amount');

-- CreateTable
CREATE TABLE "PackageDiscount" (
    "id" TEXT NOT NULL,
    "childId" TEXT NOT NULL,
    "directionId" TEXT,
    "type" "PackageDiscountType" NOT NULL,
    "value" DECIMAL(10,2) NOT NULL,
    "validFrom" DATE NOT NULL,
    "validTo" DATE,
    "reason" TEXT NOT NULL,
    "createdById" TEXT NOT NULL,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "voidedAt" TIMESTAMP(3),
    "voidedById" TEXT,
    "voidReason" TEXT,

    CONSTRAINT "PackageDiscount_pkey" PRIMARY KEY ("id")
);

-- CreateIndex
CREATE INDEX "PackageDiscount_childId_idx" ON "PackageDiscount"("childId");

-- AddForeignKey
ALTER TABLE "PackageDiscount" ADD CONSTRAINT "PackageDiscount_childId_fkey" FOREIGN KEY ("childId") REFERENCES "Child"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "PackageDiscount" ADD CONSTRAINT "PackageDiscount_directionId_fkey" FOREIGN KEY ("directionId") REFERENCES "Direction"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "PackageDiscount" ADD CONSTRAINT "PackageDiscount_createdById_fkey" FOREIGN KEY ("createdById") REFERENCES "User"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "PackageDiscount" ADD CONSTRAINT "PackageDiscount_voidedById_fkey" FOREIGN KEY ("voidedById") REFERENCES "User"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

