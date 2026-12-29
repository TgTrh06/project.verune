from __future__ import annotations

import base64
import io

from PIL import Image, ImageEnhance, ImageFilter, ImageOps

try:
    import numpy as np  # type: ignore
except Exception:  # pragma: no cover - optional fallback when numpy unavailable
    np = None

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


def estimate_skew_angle(gray_img: Image.Image, max_angle: float = 10.0, step: float = 0.5) -> float:
    """Estimates small document skew angle in [-max_angle, max_angle] via horizontal projection variance."""
    gray = gray_img.convert("L") if gray_img.mode != "L" else gray_img
    thumb = make_thumbnail(gray, max_dim=680)
    w, h = thumb.size
    if w < 120 or h < 120:
        return 0.0

    # Sample foreground ink mask (auto-threshold relative to median brightness)
    if np is not None:
        arr = np.asarray(thumb, dtype=np.float32)
        bg = float(np.percentile(arr, 75))
        thresh = max(40.0, min(210.0, bg - 28.0))
        ink_mask = (arr < thresh).astype(np.uint8) * 255
        total_ink = int(ink_mask.sum() // 255)
        if total_ink < max(400, int(w * h * 0.004)):
            return 0.0
        binary_img = Image.fromarray(ink_mask, mode="L")
    else:
        hist = thumb.histogram()
        total = max(1, sum(hist))
        cum = 0
        p75 = 220
        for idx, cnt in enumerate(hist):
            cum += cnt
            if cum >= total * 0.75:
                p75 = idx
                break
        thresh = max(40, min(210, p75 - 28))
        binary_img = thumb.point(lambda p: 255 if p < thresh else 0, mode="L")

    def _score_angle(angle: float) -> float:
        rot = binary_img if abs(angle) < 1e-6 else binary_img.rotate(angle, resample=Image.Resampling.NEAREST, fillcolor=0)
        if np is not None:
            m = np.asarray(rot, dtype=np.float32)
            row_sums = m.sum(axis=1)
            return float(np.var(row_sums))
        rw, rh = rot.size
        px = list(rot.getdata())
        row_sums_py = [sum(px[r * rw : (r + 1) * rw]) for r in range(rh)]
        mean_v = sum(row_sums_py) / max(1, rh)
        return sum((v - mean_v) ** 2 for v in row_sums_py) / max(1, rh)

    base_score = _score_angle(0.0)
    if base_score <= 1e-6:
        return 0.0

    best_angle = 0.0
    best_score = base_score

    # Coarse sweep (step=1.0) first, then refine around best (+/- 1.5 deg at requested step)
    coarse_step = max(1.0, step * 2.0)
    a = -max_angle
    while a <= max_angle + 1e-6:
        if abs(a) >= 0.4:
            sc = _score_angle(a)
            if sc > best_score:
                best_score = sc
                best_angle = a
        a += coarse_step

    if abs(best_angle) >= 0.4 and step < coarse_step:
        ref_start = max(-max_angle, best_angle - 1.5)
        ref_end = min(max_angle, best_angle + 1.5)
        ra = ref_start
        while ra <= ref_end + 1e-6:
            sc = _score_angle(ra)
            if sc > best_score:
                best_score = sc
                best_angle = ra
            ra += step

    if abs(best_angle) < 0.4 or best_score < base_score * 1.08:
        return 0.0
    return round(float(best_angle), 2)


def deskew_image(image: Image.Image, max_angle: float = 10.0) -> tuple[Image.Image, float]:
    """Rotates tilted scans back upright when small skew >= 0.4 deg is confidently detected."""
    gray = image.convert("L") if image.mode != "L" else image
    angle = estimate_skew_angle(gray, max_angle=max_angle, step=0.5)
    if abs(angle) < 0.4:
        return image, 0.0
    fill = 248 if image.mode == "L" else (248, 248, 248)
    rotated = image.rotate(angle, resample=Image.Resampling.BICUBIC, expand=True, fillcolor=fill)
    return rotated, angle


def flatten_illumination(image: Image.Image, *, strength: float = 0.85) -> Image.Image:
    """Suppresses crease shadows and uneven lighting via downscaled background division."""
    is_gray = image.mode == "L"
    work_l = image if is_gray else image.convert("L")
    w, h = work_l.size
    if w < 80 or h < 80:
        return image

    # Downscale to compute smooth local illumination field quickly
    bg_scale = max(1.0, max(w, h) / 260.0)
    bw = max(16, int(round(w / bg_scale)))
    bh = max(16, int(round(h / bg_scale)))
    bg_small = work_l.resize((bw, bh), Image.Resampling.BILINEAR).filter(ImageFilter.GaussianBlur(radius=9))
    bg_full = bg_small.resize((w, h), Image.Resampling.BILINEAR)

    if np is not None:
        bg_arr = np.asarray(bg_full, dtype=np.float32)
        bg_std = float(np.std(bg_arr))
        # Skip flat digital scans whose background illumination is already uniform
        if bg_std < 9.0:
            return image
        bg_safe = np.maximum(bg_arr, 32.0)
        if is_gray:
            src = np.asarray(image, dtype=np.float32)
            flat = np.clip((src / bg_safe) * 242.0, 0.0, 255.0)
            blended = src * (1.0 - strength) + flat * strength
            return Image.fromarray(blended.astype(np.uint8), mode="L")
        src_rgb = np.asarray(image.convert("RGB"), dtype=np.float32)
        ratio = (242.0 / bg_safe)[..., None]
        flat_rgb = np.clip(src_rgb * ratio, 0.0, 255.0)
        blended_rgb = src_rgb * (1.0 - strength) + flat_rgb * strength
        return Image.fromarray(blended_rgb.astype(np.uint8), mode="RGB")

    # Pure-PIL lightweight fallback when numpy is unavailable
    bg_ext = bg_full.getextrema()
    if (bg_ext[1] - bg_ext[0]) < 24:
        return image
    return ImageOps.autocontrast(image, cutoff=0.5)


def preprocess_for_tesseract(image: Image.Image) -> tuple[Image.Image, list[str]]:
    """EXIF transpose, bomb guard, upscale small scans, illumination flatten, deskew, autocontrast & sharpen."""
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
    flattened = flatten_illumination(gray, strength=0.88)
    if flattened is not gray:
        warnings.append("ILLUMINATION_FLATTENED: Đã chuẩn hóa ánh sáng nền & giảm bóng nếp gấp.")
    deskewed, skew_deg = deskew_image(flattened, max_angle=10.0)
    if abs(skew_deg) >= 0.4:
        warnings.append(f"AUTO_DESKEWED_{skew_deg:.1f}: Đã tự động căn thẳng góc nghiêng {skew_deg:+.1f}°.")
    enhanced = ImageOps.autocontrast(deskewed, cutoff=1)
    sharpened = enhanced.filter(ImageFilter.UnsharpMask(radius=1.2, percent=135, threshold=3))
    return sharpened, warnings


def enhance_blurry_image(image: Image.Image) -> Image.Image:
    """Denoise before upscale, flatten lighting, gentle contrast lift, and unsharp mask."""
    base = image.convert("L") if image.mode != "L" else image.copy()
    flat = flatten_illumination(base, strength=0.92)
    denoised = flat.filter(ImageFilter.MedianFilter(size=3))
    w, h = denoised.size
    if w > 0 and h > 0 and max(w, h) < 1600:
        scale = min(2.0, 1800.0 / float(max(w, h)))
        denoised = denoised.resize((max(1, int(round(w * scale))), max(1, int(round(h * scale)))), Image.Resampling.LANCZOS)
    contrasted = ImageOps.autocontrast(denoised, cutoff=1)
    boosted = ImageEnhance.Contrast(contrasted).enhance(1.25)
    sharpened = boosted.filter(ImageFilter.UnsharpMask(radius=1.2, percent=115, threshold=8))
    return sharpened


def _prepare_oriented_rgb_for_vlm(
    raw_bytes: bytes,
    *,
    rotate_deg: int = 0,
    enhance_blur: bool = False,
) -> Image.Image:
    with Image.open(io.BytesIO(raw_bytes)) as img:
        oriented = ImageOps.exif_transpose(img).convert("RGB")
        if rotate_deg in (90, 180, 270):
            oriented = oriented.rotate(-rotate_deg, expand=True)
        oriented, _ = deskew_image(oriented, max_angle=10.0)
        if enhance_blur:
            oriented = flatten_illumination(oriented, strength=0.72)
            oriented = ImageOps.autocontrast(oriented, cutoff=0.5)
            oriented = ImageEnhance.Contrast(oriented).enhance(1.18)
            oriented = oriented.filter(ImageFilter.UnsharpMask(radius=1.0, percent=115, threshold=5))
        return oriented


def downscale_image_for_vlm(
    raw_bytes: bytes,
    fallback_mime: str = "image/png",
    max_dim: int = 1600,
    rotate_deg: int = 0,
    enhance_blur: bool = False,
) -> tuple[str, str]:
    """Deskews, optionally flattens crease shadows, and encodes crisp JPEG up to 1800px for VLM Vision."""
    try:
        oriented = _prepare_oriented_rgb_for_vlm(raw_bytes, rotate_deg=rotate_deg, enhance_blur=enhance_blur)
        target_dim = min(1800, max(max_dim, 1600)) if enhance_blur else min(1800, max_dim)
        if max(oriented.size) > target_dim:
            oriented.thumbnail((target_dim, target_dim), Image.Resampling.LANCZOS)
        out = io.BytesIO()
        oriented.save(out, format="JPEG", quality=90 if enhance_blur else 85, optimize=True)
        return base64.b64encode(out.getvalue()).decode("ascii"), "image/jpeg"
    except Exception:
        return base64.b64encode(raw_bytes).decode("ascii"), fallback_mime


def build_focused_vlm_crops(
    raw_bytes: bytes,
    *,
    rotate_deg: int = 0,
    max_dim: int = 1600,
) -> list[tuple[str, str, str]]:
    """Returns zoomed JPEG crops of header (top 44%) and totals (bottom 44%) for Round-2 Verify-and-Repair."""
    crops: list[tuple[str, str, str]] = []
    try:
        oriented = _prepare_oriented_rgb_for_vlm(raw_bytes, rotate_deg=rotate_deg, enhance_blur=True)
        w, h = oriented.size
        if w < 100 or h < 140:
            return crops
        regions = (
            ("header", (0, 0, w, max(1, int(round(h * 0.44))))),
            ("totals", (0, max(0, int(round(h * 0.56))), w, h)),
        )
        for name, box in regions:
            patch = oriented.crop(box)
            if max(patch.size) > max_dim:
                patch.thumbnail((max_dim, max_dim), Image.Resampling.LANCZOS)
            out = io.BytesIO()
            patch.save(out, format="JPEG", quality=90, optimize=True)
            crops.append((name, base64.b64encode(out.getvalue()).decode("ascii"), "image/jpeg"))
    except Exception:
        return []
    return crops
