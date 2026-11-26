import {
  Body,
  Controller,
  Get,
  HttpCode,
  Param,
  Post,
  Query,
  UseGuards,
} from '@nestjs/common';
import { PermissionArea, PermissionLevel } from '@prisma/client';
import { JwtAuthGuard } from '../auth/guards/jwt-auth.guard';
import { RolesGuard } from '../auth/guards/roles.guard';
import { CurrentUser } from '../common/decorators/current-user.decorator';
import { Permission } from '../common/decorators/permission.decorator';
import type { AuthenticatedUser } from '../common/types/authenticated-user.type';
import { VoidDto } from '../finance/dto/void.dto';
import { ApplyPackageDiscountDto } from './dto/apply-package-discount.dto';
import { CreatePackageDiscountDto } from './dto/create-package-discount.dto';
import { PackagePriceQueryDto } from './dto/package-price-query.dto';
import { PackageDiscountsService } from './package-discounts.service';

@UseGuards(JwtAuthGuard, RolesGuard)
@Permission(PermissionArea.classes, PermissionLevel.view)
@Controller()
export class PackageDiscountsController {
  constructor(private discounts: PackageDiscountsService) {}

  @Get('children/:childId/package-discounts')
  list(
    @Param('childId') childId: string,
    @CurrentUser() user: AuthenticatedUser,
  ) {
    return this.discounts.list(childId, user);
  }

  @Get('children/:childId/package-price')
  price(
    @Param('childId') childId: string,
    @Query() query: PackagePriceQueryDto,
    @CurrentUser() user: AuthenticatedUser,
  ) {
    return this.discounts.price(childId, query, user);
  }

  @Permission(PermissionArea.classes, PermissionLevel.edit)
  @Post('children/:childId/package-discounts')
  create(
    @Param('childId') childId: string,
    @Body() dto: CreatePackageDiscountDto,
    @CurrentUser() user: AuthenticatedUser,
  ) {
    return this.discounts.create(childId, dto, user);
  }

  @Permission(PermissionArea.classes, PermissionLevel.edit)
  @Post('package-discounts/:id/void')
  @HttpCode(200)
  void(
    @Param('id') id: string,
    @Body() dto: VoidDto,
    @CurrentUser() user: AuthenticatedUser,
  ) {
    return this.discounts.void(id, dto.reason, user);
  }

  @Permission(PermissionArea.classes, PermissionLevel.edit)
  @Get('package-discounts/:id/apply')
  previewApply(
    @Param('id') id: string,
    @Query() query: ApplyPackageDiscountDto,
    @CurrentUser() user: AuthenticatedUser,
  ) {
    return this.discounts.previewApply(id, query, user);
  }

  @Permission(PermissionArea.classes, PermissionLevel.edit)
  @Post('package-discounts/:id/apply')
  @HttpCode(200)
  apply(
    @Param('id') id: string,
    @Body() dto: ApplyPackageDiscountDto,
    @CurrentUser() user: AuthenticatedUser,
  ) {
    return this.discounts.apply(id, dto, user);
  }
}
