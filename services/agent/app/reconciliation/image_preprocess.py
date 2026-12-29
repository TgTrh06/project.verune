from __future__ import annotations

import base64
import io

from PIL import Image, ImageEnhance, ImageFilter, ImageOps

MAX_ALLOWED_IMAGE_PIXELS = 25_000_000


def make_thumbnail(image: Image.Image, max_dim: int = 900) -> Image.Image:
    """Returns a fast downscaled copy preserving aspect ratio for rapid OSD / angle probing."""
    w, h = image.size
    if max(w, h) <= max_dim:
        return image.copy()
    scale = max_dim / float(max(w, h))
    return image.resize(
        (max(1, int(round(w * scale))), max(1, int(round(h * scale)))),
        Image.Resampling.BILINEAR,
    )


def preprocess_for_tesseract(image: Image.Image) -> tuple[Image.Image, list[str]]:
    """EXIF transpose, bomb guard, upscale small/narrow scans, autocontrast, and UnsharpMask."""
    warnings: list[str] = []
    oriented = ImageOps.exif_transpose(image)
    w, h = oriented.size
    if w * h > MAX_ALLOWED_IMAGE_PIXELS:
        warnings.append("IMAGE_TOO_LARGE: Ảnh vượt quá 25MP, đã thu gọn an toàn trước khi OCR.")
        scale = (MAX_ALLOWED_IMAGE_PIXELS / float(w * h)) ** 0.5
        oriented = oriented.resize((max(1, int(w * scale)), max(1, int(h * scale))), Image.Resampling.LANCZOS)
        w, h = oriented.size

    rgb = oriented.convert("RGB")
    if max(w, h) < 1200 and max(w, h) > 0:
        scale_up = min(2.4, 1600.0 / float(max(w, h)))
        rgb = rgb.resize((max(1, int(round(w * scale_up))), max(1, int(round(h * scale_up)))), Image.Resampling.LANCZOS)
        w, h = rgb.size
    elif min(w, h) < 820 and min(w, h) > 0 and max(w, h) < 2800:
        scale_up = min(2.0, 900.0 / float(min(w, h)), 2800.0 / float(max(w, h)))
        if scale_up > 1.05:
            rgb = rgb.resize((max(1, int(round(w * scale_up))), max(1, int(round(h * scale_up)))), Image.Resampling.LANCZOS)
            w, h = rgb.size
    if max(w, h) > 2800:
        scale_down = 2800.0 / float(max(w, h))
        rgb = rgb.resize((max(1, int(round(w * scale_down))), max(1, int(round(h * scale_down)))), Image.Resampling.LANCZOS)

    gray = ImageOps.grayscale(rgb)
    enhanced = ImageOps.autocontrast(gray, cutoff=1)
    sharpened = enhanced.filter(ImageFilter.UnsharpMask(radius=1.2, percent=135, threshold=3))
    return sharpened, warnings


def enhance_blurry_image(image: Image.Image) -> Image.Image:
    """Denoise before upscale, gentle autocontrast/contrast, and high-threshold unsharp mask to avoid speckles."""
    base = image.convert("L") if image.mode != "L" else image.copy()
    denoised = base.filter(ImageFilter.MedianFilter(size=3))
    w, h = denoised.size
    if w > 0 and h > 0 and max(w, h) < 1600:
        scale = min(2.0, 1800.0 / float(max(w, h)))
        denoised = denoised.resize((max(1, int(round(w * scale))), max(1, int(round(h * scale)))), Image.Resampling.LANCZOS)
    contrasted = ImageOps.autocontrast(denoised, cutoff=1)
    boosted = ImageEnhance.Contrast(contrasted).enhance(1.25)
    sharpened = boosted.filter(ImageFilter.UnsharpMask(radius=1.2, percent=115, threshold=8))
    return sharpened


def downscale_image_for_vlm(
    raw_bytes: bytes,
    fallback_mime: str = "image/png",
    max_dim: int = 1280,
    rotate_deg: int = 0,
    enhance_blur: bool = False,
) -> tuple[str, str]:
    """Resizes scans to JPEG, applies detected rotation, and applies gentle RGB contrast lift for blurry VLM rescue."""
    try:
        with Image.open(io.BytesIO(raw_bytes)) as img:
            oriented = ImageOps.exif_transpose(img).convert("RGB")
            if rotate_deg in (90, 180, 270):
                oriented = oriented.rotate(-rotate_deg, expand=True)
            if enhance_blur:
                oriented = ImageOps.autocontrast(oriented, cutoff=0.5)
                oriented = ImageEnhance.Contrast(oriented).enhance(1.18)
                target_dim = max(max_dim, 1400)
            else:
                target_dim = max_dim
            if max(oriented.size) > target_dim:
                oriented.thumbnail((target_dim, target_dim), Image.Resampling.LANCZOS)
            out = io.BytesIO()
            oriented.save(out, format="JPEG", quality=88 if enhance_blur else 82, optimize=True)
            return base64.b64encode(out.getvalue()).decode("ascii"), "image/jpeg"
    except Exception:
        return base64.b64encode(raw_bytes).decode("ascii"), fallback_mime
