import { Type } from 'class-transformer';
import {
  IsBoolean,
  IsNumber,
  IsOptional,
  IsString,
  Max,
  Min,
  ValidateNested,
} from 'class-validator';

class PricePointDto {
  @Type(() => Number)
  @IsNumber()
  @Min(-90)
  @Max(90)
  latitude!: number;

  @Type(() => Number)
  @IsNumber()
  @Min(-180)
  @Max(180)
  longitude!: number;
}

export class QuoteDto {
  @Type(() => Number)
  @IsNumber()
  @Min(0)
  @Max(2000)
  km!: number;

  @Type(() => Number)
  @IsNumber()
  @Min(0)
  @Max(24 * 60)
  minutes!: number;

  @IsOptional()
  @IsString()
  classId?: string;

  @IsOptional()
  @Type(() => Number)
  @IsNumber()
  @Min(0)
  waitMinutes?: number;

  @IsOptional()
  @IsBoolean()
  airport?: boolean;

  @IsOptional()
  @IsBoolean()
  intercity?: boolean;

  @IsOptional()
  @IsString()
  promoCode?: string;

  /** Origin/destination let the same-route price rule match recent quotes. */
  @IsOptional()
  @ValidateNested()
  @Type(() => PricePointDto)
  pickup?: PricePointDto;

  @IsOptional()
  @ValidateNested()
  @Type(() => PricePointDto)
  dropoff?: PricePointDto;
}
