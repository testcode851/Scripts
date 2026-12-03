// Independently encoded with Pillow. Both 16-bit files contain the same 40 × 32
// image: 30000 + (x % 3) + (x >= 20 ? 12 : 0), with one hot pixel at (17, 15).
// The other images are 4 × 3 and include a two-color indexed BMP.
export const fixtures = [
  { name: "faint.tif", mime: "image/tiff", depth: 16, base64:
    "SUkqAEgAAAB4nO2WsREAIAgDVwJrdKufHzdQO5tvUqbgkg9BMoirLor5oKEf3i/NC/bjDw+65VXJZ9yjcM/xf5lHnm4Ppl1lCQAAAQMAAQAAACgAAAABAQMAAQAAACAAAAACAQMAAQAAABAAAAADAQMAAQAAAAgAAAAGAQMAAQAAAAEAAAARAQQAAQAAAAgAAAAWAQMAAQAAACAAAAAXAQQAAQAAAEAAAAAcAQMAAQAAAAEAAAAAAAAA" },
  { name: "faint.png", mime: "image/png", depth: 16, base64:
    "iVBORw0KGgoAAAANSUhEUgAAACgAAAAgEAAAAAAVVrmfAAAAV0lEQVR4nO3QsQ2AQAxDUcc9uyAxGwzBbqx0oo5AgpNd+hWpol+49hWFwvi8y4+fwiDMmKCMeqJLUEdDo0nwzXnBu+GxmYNzOPmf4FM21NHQaBLU2Te8Af3lD/F4K9/gAAAAAElFTkSuQmCC" },
  { name: "gray.png", mime: "image/png", depth: 8, base64:
    "iVBORw0KGgoAAAANSUhEUgAAAAQAAAADCAAAAACRn/EaAAAAE0lEQVR4nGM00lDzYGJgYGAAEwAJ4ADO2plNZAAAAABJRU5ErkJggg==" },
  { name: "indexed.bmp", mime: "image/bmp", depth: 8, base64:
    "Qk1KAAAAAAAAAD4AAAAoAAAABAAAAAMAAAABAAgAAAAAAAwAAADEDgAAxA4AAAIAAAACAAAAYDAYADy08AAAAQABAAEAAQABAAE=" },
  { name: "color.bmp", mime: "image/bmp", depth: 24, base64:
    "Qk1aAAAAAAAAADYAAAAoAAAABAAAAAMAAAABABgAAAAAACQAAADEDgAAxA4AAAAAAAAAAAAAYDAYPLTwQEBAAAAAYDAYPLTwQEBAAAAAYDAYPLTwQEBAAAAA" },
];

export function fixtureFile(fixture) {
  const bytes = Uint8Array.from(atob(fixture.base64), ch => ch.charCodeAt(0));
  return new File([bytes], fixture.name, { type: fixture.mime, lastModified: 1700000000000 });
}
