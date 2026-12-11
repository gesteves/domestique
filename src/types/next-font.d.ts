// Next.js only transforms a font import whose specifier is exactly
// 'next/font/google', which NodeNext resolution can't find on its own
// (the package has no exports map), so point the types at it here.
declare module 'next/font/google' {
  export * from 'next/font/google/index.js';
}
