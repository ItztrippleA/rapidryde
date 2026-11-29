/** Map vehicle year / category / fuel to the ride product the driver can serve. */
export function suggestVehicleClass(input: {
  year?: string | number;
  category?: string;
  fuelType?: string;
}): 'ryde' | 'comfort' | 'xl' | 'executive' | 'green' | 'keke' {
  const category = String(input.category || '')
    .trim()
    .toLowerCase();
  const fuel = String(input.fuelType || '')
    .trim()
    .toLowerCase();
  const year = Number(input.year) || 0;
  const now = new Date().getFullYear();

  if (category.includes('keke')) return 'keke';
  if (fuel === 'cng') return 'green';
  if (category === 'premium') return 'executive';
  if (category === 'suv') return 'xl';
  // Cars within the last 6 model years → Comfort; older everyday cars → Ryde.
  if (year >= now - 5) return 'comfort';
  return 'ryde';
}

export function driverServesClass(
  driverClassId: string | undefined | null,
  rideClassId: string | undefined | null,
) {
  const ride = String(rideClassId || 'ryde').toLowerCase();
  if (ride === 'along') return true;
  const driver = String(driverClassId || 'ryde').toLowerCase();
  return driver === ride;
}
