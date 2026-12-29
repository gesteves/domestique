import type { GoogleAddressComponent } from '../clients/google-geocoding.js';

/**
 * A short name for a geocoded place: "Boise, Idaho", "Girona, Spain". The
 * state or province stands in for the country in the US, Canada and the UK,
 * and a county for a missing US city. Undefined when nothing names it.
 */
export function placeName(components: GoogleAddressComponent[] | undefined): string | undefined {
  const find = (type: string) => components?.find((c) => c.types?.includes(type))?.long_name?.replaceAll("'", '’');
  const city = find('locality') ?? find('sublocality');
  const region = find('administrative_area_level_1');
  const county = find('administrative_area_level_2');
  const country = find('country');

  if (county === 'Teton County' && region === 'Wyoming') return 'Jackson Hole, Wyoming';
  if (city === 'New York' && region === 'New York') return 'New York City';
  if (region === 'District of Columbia') return 'Washington, DC';
  if (city === 'Ciudad de México') return 'Mexico City, Mexico';

  const parts =
    country === 'United States'
      ? [city ?? county, region]
      : country === 'United Kingdom' || country === 'Canada'
        ? [city, region]
        : [city, country];
  return parts.filter(Boolean).join(', ') || undefined;
}
