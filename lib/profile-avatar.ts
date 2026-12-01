/** Only authenticated avatar endpoints or HTTPS provider images are displayed. */
export function profileImageSource(user: { id: string; avatarUrl?: string | null }): string | null {
  const value = user.avatarUrl;
  if (!value || value.length > 4096 || /[\u0000-\u0020\u007f]/.test(value)) return null;
  try {
    if (value.startsWith("/account-api/profile/avatar?")) {
      const url = new URL(value, "https://perceptronlab.dev");
      return url.pathname === "/account-api/profile/avatar" && url.searchParams.get("account") === user.id && !url.hash ? value : null;
    }
    const url = new URL(value);
    return url.protocol === "https:" && !url.username && !url.password ? url.href : null;
  } catch { return null; }
}

/** Without a photo, an avatar shows the first letter or digit of the username, or of the email when the username has none. */
export function profileInitial(user: { name: string; email?: string | null }): string {
  for (const text of [user.name, user.email ?? ""]) {
    const character = text.match(/[\p{L}\p{N}]/u)?.[0];
    if (character) return Array.from(character.toLocaleUpperCase("en-US"))[0];
  }
  return "?";
}

export const MAX_PHOTO_BYTES = 5 * 1024 * 1024;
const MAX_AVATAR_BYTES = 48 * 1024;

/** The original image stays on the device; only a small metadata-free JPEG is sent. */
export async function prepareProfilePhoto(file: File): Promise<string> {
  if (!["image/jpeg", "image/png", "image/webp"].includes(file.type)) throw new Error("Choose a JPG, PNG or WebP image.");
  if (file.size > MAX_PHOTO_BYTES) throw new Error("Choose an image smaller than 5 MB.");
  let bitmap: ImageBitmap;
  try { bitmap = await createImageBitmap(file, { imageOrientation: "from-image" }); }
  catch { throw new Error("That image could not be opened. Try another photo."); }
  try {
    if (!bitmap.width || !bitmap.height || bitmap.width * bitmap.height > 16_000_000) throw new Error("Choose an image with no more than 16 million pixels.");
    const canvas = document.createElement("canvas");
    canvas.width = canvas.height = 256;
    const context = canvas.getContext("2d");
    if (!context) throw new Error("Your browser could not prepare the photo. Please try again.");
    const side = Math.min(bitmap.width, bitmap.height);
    context.fillStyle = "#ffffff";
    context.fillRect(0, 0, 256, 256);
    context.drawImage(bitmap, (bitmap.width - side) / 2, (bitmap.height - side) / 2, side, side, 0, 0, 256, 256);
    for (const quality of [0.85, 0.7, 0.5, 0.35]) {
      const image = canvas.toDataURL("image/jpeg", quality);
      if (image.startsWith("data:image/jpeg;base64,") && (image.length - 23) * 3 / 4 <= MAX_AVATAR_BYTES) return image;
    }
    throw new Error("That photo is still too large. Try a simpler or smaller image.");
  } finally { bitmap.close(); }
}
