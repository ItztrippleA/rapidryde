import { Type } from 'class-transformer';
import {
  IsArray,
  IsBoolean,
  IsIn,
  IsNumber,
  IsOptional,
  IsString,
  Max,
  Min,
  ValidateNested,
} from 'class-validator';

class BandDto {
  @IsString()
  id!: string;

  @IsString()
  label!: string;

  @IsOptional()
  @Type(() => Number)
  @IsNumber()
  upToKm!: number | null;

  @Type(() => Number)
  @IsNumber()
  @Min(0)
  perKm!: number;
}

class ClassDto {
  @IsString()
  id!: string;

  @IsString()
  label!: string;

  @Type(() => Number)
  @IsNumber()
  @Min(0.1)
  @Max(10)
  multiplier!: number;
}

class SurgeLevelDto {
  @IsString()
  id!: string;

  @IsString()
  label!: string;

  @Type(() => Number)
  @IsNumber()
  @Min(1)
  @Max(5)
  multiplier!: number;
}

class SurgeDto {
  @IsOptional()
  @IsBoolean()
  enabled?: boolean;

  @IsOptional()
  @IsString()
  levelId?: string;

  @IsOptional()
  @Type(() => Number)
  @IsNumber()
  @Min(1)
  @Max(5)
  max?: number;

  @IsOptional()
  @IsArray()
  @ValidateNested({ each: true })
  @Type(() => SurgeLevelDto)
  levels?: SurgeLevelDto[];
}

class ConsistencyDto {
  @IsOptional()
  @IsBoolean()
  enabled?: boolean;

  @IsOptional()
  @Type(() => Number)
  @IsNumber()
  @Min(1)
  @Max(24 * 60)
  windowMinutes?: number;

  @IsOptional()
  @Type(() => Number)
  @IsNumber()
  @Min(0)
  @Max(1)
  windowMaxDifference?: number;

  @IsOptional()
  @Type(() => Number)
  @IsNumber()
  @Min(1)
  @Max(24 * 60)
  extendedWindowMinutes?: number;

  @IsOptional()
  @Type(() => Number)
  @IsNumber()
  @Min(0)
  @Max(1)
  extendedMaxDifference?: number;
}

class OpsDto {
  @IsOptional()
  @Type(() => Number)
  @IsNumber()
  @Min(0)
  maxStops?: number;

  @IsOptional()
  @Type(() => Number)
  @IsNumber()
  @Min(0)
  minorDetourMeters?: number;

  @IsOptional()
  @Type(() => Number)
  @IsNumber()
  @Min(0)
  moderateDetourMeters?: number;

  @IsOptional()
  @Type(() => Number)
  @IsNumber()
  @Min(0)
  freeWaitMinutes?: number;

  @IsOptional()
  @Type(() => Number)
  @IsNumber()
  @Min(0)
  waitWarningMinutes?: number;

  @IsOptional()
  @Type(() => Number)
  @IsNumber()
  @Min(0)
  waitGraceMinutes?: number;

  @IsOptional()
  @IsBoolean()
  waitAppliesToPickup?: boolean;

  @IsOptional()
  @IsBoolean()
  waitAppliesToStops?: boolean;

  @IsOptional()
  @Type(() => Number)
  @IsNumber()
  @Min(0)
  arrivalGeofenceMeters?: number;

  @IsOptional()
  @Type(() => Number)
  @IsNumber()
  @Min(0)
  trafficCompMinDelayMinutes?: number;

  @IsOptional()
  @Type(() => Number)
  @IsNumber()
  @Min(0)
  trafficCompPerMinute?: number;

  @IsOptional()
  @Type(() => Number)
  @IsNumber()
  @Min(0)
  trafficCompMaxPerTrip?: number;

  @IsOptional()
  @IsArray()
  @IsString({ each: true })
  trafficCompClassIds?: string[];

  @IsOptional()
  @IsArray()
  @IsString({ each: true })
  trafficCompCities?: string[];

  @IsOptional()
  @IsBoolean()
  chargePassengerForTraffic?: boolean;
}

export class UpdatePricingDto {
  @IsOptional()
  @Type(() => Number)
  @IsNumber()
  @Min(0)
  baseFare?: number;

  @IsOptional()
  @Type(() => Number)
  @IsNumber()
  @Min(0)
  perKm?: number;

  @IsOptional()
  @Type(() => Number)
  @IsNumber()
  @Min(0)
  perMinute?: number;

  @IsOptional()
  @Type(() => Number)
  @IsNumber()
  @Min(0)
  minimumFare?: number;

  @IsOptional()
  @Type(() => Number)
  @IsNumber()
  @Min(0)
  bookingFee?: number;

  @IsOptional()
  @Type(() => Number)
  @IsNumber()
  @Min(0)
  cancellationFee?: number;

  @IsOptional()
  @Type(() => Number)
  @IsNumber()
  @Min(0)
  waitPerMinute?: number;

  @IsOptional()
  @Type(() => Number)
  @IsNumber()
  @Min(0)
  @Max(100)
  commissionPercent?: number;

  @IsOptional()
  @Type(() => Number)
  @IsNumber()
  @Min(1)
  nightMultiplier?: number;

  /** 24h clock hour the night rate starts. */
  @IsOptional()
  @Type(() => Number)
  @IsNumber()
  @Min(0)
  @Max(23)
  nightStartHour?: number;

  /** 24h clock hour the night rate ends. */
  @IsOptional()
  @Type(() => Number)
  @IsNumber()
  @Min(0)
  @Max(23)
  nightEndHour?: number;

  @IsOptional()
  @Type(() => Number)
  @IsNumber()
  @Min(1)
  holidayMultiplier?: number;

  @IsOptional()
  @IsBoolean()
  holidayActive?: boolean;

  @IsOptional()
  @Type(() => Number)
  @IsNumber()
  @Min(1)
  rainMultiplier?: number;

  @IsOptional()
  @Type(() => Number)
  @IsNumber()
  @Min(0)
  airportAddOn?: number;

  @IsOptional()
  @Type(() => Number)
  @IsNumber()
  @Min(1)
  @Max(5)
  maxTotalMultiplier?: number;

  @IsOptional()
  @Type(() => Number)
  @IsNumber()
  @Min(1)
  @Max(1000)
  roundingStep?: number;

  @IsOptional()
  @ValidateNested()
  @Type(() => SurgeDto)
  surge?: SurgeDto;

  @IsOptional()
  @ValidateNested()
  @Type(() => ConsistencyDto)
  consistency?: ConsistencyDto;

  @IsOptional()
  @Type(() => Number)
  @IsNumber()
  @Min(0)
  intercityPerKm?: number;

  @IsOptional()
  @IsIn(['flat', 'banded'])
  distanceMode?: 'flat' | 'banded';

  @IsOptional()
  @IsArray()
  @ValidateNested({ each: true })
  @Type(() => BandDto)
  bands?: BandDto[];

  @IsOptional()
  @IsArray()
  @ValidateNested({ each: true })
  @Type(() => ClassDto)
  classes?: ClassDto[];

  @IsOptional()
  @ValidateNested()
  @Type(() => OpsDto)
  ops?: OpsDto;
}
