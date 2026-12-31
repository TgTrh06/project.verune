from __future__ import annotations

import io
import os
import unicodedata
import zipfile
from dataclasses import dataclass
from typing import Literal
from xml.sax.saxutils import escape

import numpy as np
from PIL import Image, ImageDraw, ImageFilter, ImageFont
from pydantic import BaseModel
from reportlab.lib.pagesizes import A4
from reportlab.lib.utils import ImageReader
from reportlab.pdfbase import pdfmetrics
from reportlab.pdfbase.ttfonts import TTFont
from reportlab.pdfgen import canvas


SampleFormat = Literal["xml", "pdf", "png"]
SampleGroup = Literal["core", "xml_nd123", "pdf_layout", "scan_hard"]
SampleDifficulty = Literal["standard", "hard", "extreme"]


class DemoSampleDescriptor(BaseModel):
    id: str
    titleVi: str
    subtitleVi: str
    titleEn: str | None = None
    subtitleEn: str | None = None
    category: Literal["clean", "mismatch", "fraud"]
    filename: str
    mimeType: str
    expectedSubtotalVnd: int
    expectedVatVnd: int
    expectedTotalVnd: int
    vendorTaxCode: str
    buyerTaxCode: str
    featured: bool | None = None
    format: SampleFormat | None = None
    group: SampleGroup | None = None
    difficulty: SampleDifficulty | None = None
    tags: list[str] | None = None
    fileSizeBytes: int | None = None
    invoiceNumber: str | None = None
    invoiceSeries: str | None = None
    issueDate: str | None = None


@dataclass(frozen=True)
class GeneratedDemoSample:
    descriptor: DemoSampleDescriptor
    content: bytes


# Anonymized training company (valid Mod-11 MST computed independently: 0109123458)
_ANON_EDU_SELLER = "Công ty TNHH Thương mại Công nghệ & Đào tạo Minh Trí"
_ANON_EDU_ADDRESS = "Số 42 phố Duy Tân, Phường Dịch Vọng Hậu, Quận Cầu Giấy, Thành phố Hà Nội, Việt Nam"
_ANON_EDU_MST = "0109123458"
_ANON_PROVIDER_MST = "0108456782"
_ANON_BUYER_B2B = "Công ty Cổ phần Verune Việt Nam"
_ANON_BUYER_B2B_MST = "0101245486"
_ANON_BUYER_B2C_NAME = "Nguyễn Văn Minh"
_ANON_BUYER_B2C_PHONE = "0900000123"
_ANON_BUYER_B2C_CCCD = "001200000123"

_UNICODE_FONT_PATH_CANDIDATES = [
    r"C:\Windows\Fonts\arial.ttf",
    r"C:\Windows\Fonts\tahoma.ttf",
    r"C:\Windows\Fonts\segoeui.ttf",
    "/usr/share/fonts/truetype/dejavu/DejaVuSans.ttf",
    "/usr/share/fonts/truetype/liberation/LiberationSans-Regular.ttf",
    "/usr/share/fonts/truetype/noto/NotoSans-Regular.ttf",
]

_REGISTERED_FONT_NAME: str | None = None
_CACHE: dict[str, GeneratedDemoSample] | None = None


def _find_ttf_font_path() -> str | None:
    for path in _UNICODE_FONT_PATH_CANDIDATES:
        if os.path.isfile(path):
            return path
    return None


def _get_pdf_font() -> tuple[str, bool]:
    global _REGISTERED_FONT_NAME
    if _REGISTERED_FONT_NAME:
        return _REGISTERED_FONT_NAME, True
    ttf_path = _find_ttf_font_path()
    if ttf_path:
        try:
            pdfmetrics.registerFont(TTFont("VeruneSans", ttf_path))
            _REGISTERED_FONT_NAME = "VeruneSans"
            return _REGISTERED_FONT_NAME, True
        except Exception:
            pass
    return "Helvetica", False


def _ascii_fold(text: str) -> str:
    text = text.replace("đ", "d").replace("Đ", "D")
    nfd = unicodedata.normalize("NFD", text)
    return "".join(ch for ch in nfd if unicodedata.category(ch) != "Mn")


def _pdf_text(text: str, supports_unicode: bool) -> str:
    return text if supports_unicode else _ascii_fold(text)


def _format_vat_label_xml(rate: float | str) -> str:
    if isinstance(rate, str):
        return rate.strip().upper()
    if rate < 0:
        return "KCT"
    return f"{int(rate) if float(rate).is_integer() else rate}%"


def _build_nd123_xml(
    *,
    invoice_number: str,
    invoice_series: str,
    issue_date: str,
    seller_name: str,
    seller_tax_code: str,
    buyer_name: str,
    buyer_tax_code: str,
    subtotal_vnd: int,
    vat_amount_vnd: int | None = None,
    vat_vnd: int | None = None,
    total_vnd: int,
    seller_bank_account: str = "",
    seller_bank_name: str = "",
    vat_rate: float = 10.0,
    lines: list[dict] | None = None,
    include_signature: bool | None = None,
    signed: bool = True,
    # Extended NĐ123 v2.1.0 fields (optional; fully backward compatible)
    rich_v21: bool = False,
    seller_address: str = "",
    buyer_phone: str = "",
    buyer_cccd: str = "",
    omit_buyer_tax_code: bool = False,
    vat_rate_label: str | None = None,
    discount_total_vnd: int = 0,
    amount_in_words: str = "",
    dual_cqt_signature: bool = False,
    payment_method: str = "TM/CK",
    provider_tax_code: str = _ANON_PROVIDER_MST,
    adjustment_ref: dict[str, str] | None = None,
) -> bytes:
    vat_final = vat_amount_vnd if vat_amount_vnd is not None else (vat_vnd if vat_vnd is not None else 0)
    has_sig = include_signature if include_signature is not None else signed
    if has_sig:
        cqt_sig_block = (
            f"<CQT><Signature xmlns=\"http://www.w3.org/2000/09/xmldsig#\" Id=\"Tct-Demo-{escape(invoice_number)}\">"
            f"<SignedInfo><CanonicalizationMethod Algorithm=\"http://www.w3.org/TR/2001/REC-xml-c14n-20010315\"/>"
            f"<SignatureMethod Algorithm=\"http://www.w3.org/2001/04/xmldsig-more#rsa-sha256\"/></SignedInfo>"
            f"<SignatureValue>VERUNE_SYNTHETIC_CQT_SIGNATURE_NON_PRODUCTION_{escape(invoice_number)}</SignatureValue>"
            f"<KeyInfo><X509Data><X509SubjectName>CN=CỤC THUẾ MÔ PHỎNG, O=VERUNE DEMO, L=Hà Nội, C=VN</X509SubjectName>"
            f"<X509Certificate>MIIBIjANBgkqhkiG9w0BAQEFAAOCAQ8AMIIBCgKCAQEAVeruneSyntheticCqtCert</X509Certificate>"
            f"</X509Data></KeyInfo>"
            f"<Object Id=\"SigningTime-CQT-{escape(invoice_number)}\"><SignatureProperties>"
            f"<SignatureProperty Target=\"#Tct-Demo-{escape(invoice_number)}\"><SigningTime>{escape(issue_date)}T15:52:00</SigningTime></SignatureProperty>"
            f"</SignatureProperties></Object></Signature></CQT>"
            if dual_cqt_signature
            else ""
        )
        nmua_empty = "<NMua/>" if dual_cqt_signature else ""
        signature_block = (
            f"<DSCKS><NBan><Signature xmlns=\"http://www.w3.org/2000/09/xmldsig#\" Id=\"Sig-{escape(invoice_number)}\">"
            f"<SignedInfo><CanonicalizationMethod Algorithm=\"http://www.w3.org/TR/2001/REC-xml-c14n-20010315\"/>"
            f"<SignatureMethod Algorithm=\"http://www.w3.org/2001/04/xmldsig-more#rsa-sha256\"/></SignedInfo>"
            f"<SignatureValue>VERUNE_DEMO_ND123_SIG_BASE64_PAYLOAD_VALID</SignatureValue>"
            f"<KeyInfo><X509Data><X509SubjectName>OID.0.9.2342.19200300.100.1.1=MST:{escape(seller_tax_code)}, CN={escape(seller_name)}, L=Hà Nội, C=VN</X509SubjectName>"
            f"<X509Certificate>MIIBIjANBgkqhkiG9w0BAQEFAAOCAQ8AMIIBCgKCAQEAVeruneDemoCert</X509Certificate></X509Data></KeyInfo>"
            f"<Object Id=\"SigningTime-{escape(invoice_number)}\"><SignatureProperties>"
            f"<SignatureProperty Target=\"#Sig-{escape(invoice_number)}\"><SigningTime>{escape(issue_date)}T15:51:50</SigningTime></SignatureProperty>"
            f"</SignatureProperties></Object></Signature></NBan>{nmua_empty}{cqt_sig_block}</DSCKS>"
        )
    else:
        signature_block = ""

    bank_block = ""
    if seller_bank_account:
        bank_block += f"<STKNHang>{escape(seller_bank_account)}</STKNHang>"
    if seller_bank_name:
        bank_block += f"<TNHang>{escape(seller_bank_name)}</TNHang>"
    addr_block = f"<DChi>{escape(seller_address)}</DChi>" if seller_address else ""

    buyer_parts = [f"<Ten>{escape(buyer_name)}</Ten>"]
    if buyer_tax_code and not omit_buyer_tax_code:
        buyer_parts.append(f"<MST>{escape(buyer_tax_code)}</MST>")
    if buyer_phone:
        buyer_parts.append(f"<SDThoai>{escape(buyer_phone)}</SDThoai>")
    if buyer_cccd:
        buyer_parts.append(f"<CCCDan>{escape(buyer_cccd)}</CCCDan>")

    items = lines or [
        {
            "lineNo": 1,
            "sku": "VT-001",
            "description": "Thiết bị văn phòng & vật tư tiêu hao doanh nghiệp",
            "unit": "gói",
            "quantity": 1,
            "unitPriceVnd": subtotal_vnd,
            "discountRate": 0,
            "discountVnd": 0,
            "vatRate": vat_rate_label if vat_rate_label else int(vat_rate),
            "lineTotalVnd": subtotal_vnd,
            "vatAmountVnd": vat_final,
        }
    ]
    lines_xml = []
    vat_summary_buckets: dict[str, list[int]] = {}
    for item in items:
        raw_item_vat = item.get("vatRate", vat_rate_label if vat_rate_label else vat_rate)
        tsuat_str = _format_vat_label_xml(raw_item_vat)
        line_total_val = int(item["lineTotalVnd"])
        line_vat_val = int(item.get("vatAmountVnd", 0))
        bucket = vat_summary_buckets.setdefault(tsuat_str, [0, 0])
        bucket[0] += line_total_val
        bucket[1] += line_vat_val

        sku_xml = f"<MHHDVu>{escape(str(item.get('sku', '')))}</MHHDVu>" if item.get("sku") else ""
        tchat_xml = "<TChat>1</TChat>" if rich_v21 else ""
        disc_xml = ""
        if rich_v21:
            disc_rate = item.get("discountRate", 0)
            disc_amt = int(item.get("discountVnd", 0))
            disc_xml = f"<TLCKhau>{disc_rate}</TLCKhau><STCKhau>{disc_amt}</STCKhau>"
        tthue_xml = f"<TThue>{line_vat_val}</TThue>" if rich_v21 else ""
        lines_xml.append(
            f"""        <HHDVu>
          {tchat_xml}<STT>{item['lineNo']}</STT>
          {sku_xml}
          <THHDVu>{escape(str(item['description']))}</THHDVu>
          <DVTinh>{escape(str(item.get('unit', 'cái')))}</DVTinh>
          <SLuong>{item['quantity']}</SLuong>
          <DGia>{item['unitPriceVnd']}</DGia>
          {disc_xml}<ThTien>{line_total_val}</ThTien>
          <TSuat>{escape(tsuat_str)}</TSuat>
          {tthue_xml}
        </HHDVu>"""
        )

    ttchung_extra = ""
    if rich_v21:
        ttchung_extra = (
            f"\n      <PBan>2.1.0</PBan>"
            f"\n      <HDCTTChinh>{'1' if adjustment_ref else '0'}</HDCTTChinh>"
            f"\n      <TGia>1</TGia>"
            f"\n      <HTTToan>{escape(payment_method)}</HTTToan>"
            f"\n      <MSTTCGP>{escape(provider_tax_code)}</MSTTCGP>"
        )
    adj_xml = ""
    if adjustment_ref:
        adj_xml = (
            f"\n      <TTHDLQuan>"
            f"\n        <TCHDon>2</TCHDon>"
            f"\n        <LHDCLQuan>1</LHDCLQuan>"
            f"\n        <KHMSHDCLQuan>1</KHMSHDCLQuan>"
            f"\n        <KHHDCLQuan>{escape(adjustment_ref.get('series', invoice_series))}</KHHDCLQuan>"
            f"\n        <SHDCLQuan>{escape(adjustment_ref.get('number', '00000006'))}</SHDCLQuan>"
            f"\n        <NLHDCLQuan>{escape(adjustment_ref.get('issueDate', '2026-05-21'))}</NLHDCLQuan>"
            f"\n        <GChu>{escape(adjustment_ref.get('reason', 'Điều chỉnh giảm học phí theo thỏa thuận'))}</GChu>"
            f"\n      </TTHDLQuan>"
        )

    ltsuat_xml = ""
    if rich_v21:
        rows = "".join(
            f"<LTSuat><TSuat>{escape(k)}</TSuat><ThTien>{v[0]}</ThTien><TThue>{v[1]}</TThue></LTSuat>"
            for k, v in vat_summary_buckets.items()
        )
        ltsuat_xml = f"<THTTLTSuat>{rows}</THTTLTSuat>"
    ttcktmai_xml = f"<TTCKTMai>{discount_total_vnd}</TTCKTMai>" if (rich_v21 and discount_total_vnd) else ""
    words_xml = f"<TgTTTBChu>{escape(amount_in_words)}</TgTTTBChu>" if amount_in_words else ""

    dl_id = f' Id="_{escape(invoice_number)}"' if rich_v21 else ""
    qr_xml = (
        f"<DLQRCode>99600110{escape(seller_tax_code)}020110306{escape(invoice_series)}040{escape(invoice_number)}0508{escape(issue_date.replace('-', ''))}0610{total_vnd}.0</DLQRCode>"
        if rich_v21
        else ""
    )
    mccqt_xml = (
        f'<MCCQT Id="Id-Demo-{escape(invoice_number)}">00DEMO{escape(invoice_number)}A86CDA49D98BDD23F56558</MCCQT>'
        if (has_sig and rich_v21)
        else (f"<MCCQT>M1-26-{escape(invoice_number)}-009918273645</MCCQT>" if has_sig else "")
    )

    xml = f"""<?xml version="1.0" encoding="UTF-8"?>
<HDon>
  <DLHDon{dl_id}>
    <TTChung>{ttchung_extra}
      <THDon>Hóa đơn giá trị gia tăng</THDon>
      <KHMSHDon>1</KHMSHDon>
      <KHHDon>{escape(invoice_series)}</KHHDon>
      <SHDon>{escape(invoice_number)}</SHDon>
      <NLap>{escape(issue_date)}</NLap>
      <DVTTe>VND</DVTTe>{adj_xml}
    </TTChung>
    <NDHDon>
      <NBan>
        <Ten>{escape(seller_name)}</Ten>
        <MST>{escape(seller_tax_code)}</MST>
        {addr_block}{bank_block}
      </NBan>
      <NMua>
        {"".join(buyer_parts)}
      </NMua>
      <DSHHDVu>
{chr(10).join(lines_xml)}
      </DSHHDVu>
      <TToan>
        {ltsuat_xml}
        {ttcktmai_xml}
        <TgTCThue>{subtotal_vnd}</TgTCThue>
        <TgTThue>{vat_final}</TgTThue>
        <TgTTTBSo>{total_vnd}</TgTTTBSo>
        {words_xml}
      </TToan>
    </NDHDon>
  </DLHDon>
  {qr_xml}
  {mccqt_xml}
  {signature_block}
</HDon>
"""
    return xml.encode("utf-8")


def _build_vector_pdf(
    *,
    invoice_number: str,
    invoice_series: str,
    issue_date: str,
    seller_name: str,
    seller_tax_code: str,
    buyer_name: str,
    buyer_tax_code: str,
    subtotal_vnd: int,
    vat_vnd: int,
    total_vnd: int,
) -> bytes:
    buf = io.BytesIO()
    font_name, unicode_ok = _get_pdf_font()
    c = canvas.Canvas(buf, pagesize=A4)
    _, h = A4
    y = h - 64

    lines = [
        ("HÓA ĐƠN GIÁ TRỊ GIA TĂNG (VAT INVOICE)", 14),
        (f"Số hóa đơn: {invoice_number}   Ký hiệu: {invoice_series}", 11),
        (f"Ngày lập: {issue_date}", 11),
        (f"Đơn vị bán hàng: {seller_name}", 11),
        (f"MST: {seller_tax_code}", 11),
        (f"Đơn vị mua hàng: {buyer_name}", 11),
        (f"MST bên mua: {buyer_tax_code}", 11),
        ("------------------------------------------------------------", 10),
        (f"Cộng tiền hàng: {subtotal_vnd:,} VND", 11),
        (f"Tiền thuế GTGT (10%): {vat_vnd:,} VND", 11),
        (f"Tổng cộng tiền thanh toán: {total_vnd:,} VND", 12),
    ]
    for text, size in lines:
        c.setFont(font_name, size)
        c.drawString(54, y, _pdf_text(text, unicode_ok))
        y -= 24
    c.showPage()
    c.save()
    return buf.getvalue()


def _build_rich_display_pdf(
    *,
    invoice_number: str,
    invoice_series: str,
    issue_date_long: str,
    seller_name: str,
    seller_tax_code: str,
    seller_address: str,
    buyer_name: str,
    buyer_tax_code: str,
    vat_label: str,
    items: list[tuple[int, str, str, int, int, int]],
    subtotal_vnd: int,
    vat_vnd: int,
    total_vnd: int,
    amount_in_words: str,
) -> bytes:
    """Decree 123 display PDF with bordered header, line-item table and clear label-value rows."""
    buf = io.BytesIO()
    font_name, unicode_ok = _get_pdf_font()
    c = canvas.Canvas(buf, pagesize=A4)
    w, h = A4

    # Subtle outer frame
    c.setStrokeColorRGB(0.16, 0.25, 0.34)
    c.setLineWidth(1.2)
    c.rect(32, 48, w - 64, h - 84)

    # Header band
    c.setFillColorRGB(0.06, 0.16, 0.26)
    c.rect(32, h - 108, w - 64, 72, fill=1, stroke=0)
    c.setFillColorRGB(1, 1, 1)
    c.setFont(font_name, 16)
    c.drawString(48, h - 68, _pdf_text("HÓA ĐƠN GIÁ TRỊ GIA TĂNG", unicode_ok))
    c.setFont(font_name, 10)
    c.drawString(48, h - 88, _pdf_text(f"Bản thể hiện hóa đơn điện tử · {issue_date_long}", unicode_ok))

    c.setFont(font_name, 10)
    c.drawRightString(w - 48, h - 66, _pdf_text(f"Ký hiệu: {invoice_series}", unicode_ok))
    c.drawRightString(w - 48, h - 86, _pdf_text(f"Số hóa đơn: {invoice_number}", unicode_ok))

    # Seller & Buyer blocks
    c.setFillColorRGB(0.1, 0.14, 0.18)
    y = h - 134
    seller_lines = [
        f"Đơn vị bán hàng: {seller_name}",
        f"MST: {seller_tax_code}",
        f"Địa chỉ: {seller_address}",
    ]
    for line in seller_lines:
        c.setFont(font_name, 10.5)
        c.drawString(48, y, _pdf_text(line, unicode_ok))
        y -= 18

    c.setStrokeColorRGB(0.75, 0.8, 0.85)
    c.setLineWidth(0.7)
    c.line(48, y + 6, w - 48, y + 6)
    y -= 12

    buyer_lines = [
        f"Đơn vị mua hàng: {buyer_name}",
        f"MST bên mua: {buyer_tax_code}",
        "Hình thức thanh toán: TM/CK   Đơn vị tiền tệ: VND",
    ]
    for line in buyer_lines:
        c.setFont(font_name, 10.5)
        c.drawString(48, y, _pdf_text(line, unicode_ok))
        y -= 18

    # Table header
    y -= 12
    col_x = [48, 84, 305, 355, 405, 478]
    c.setFillColorRGB(0.92, 0.95, 0.97)
    c.rect(48, y - 6, w - 96, 22, fill=1, stroke=1)
    c.setFillColorRGB(0.08, 0.16, 0.24)
    c.setFont(font_name, 9.5)
    headers = ["STT", "Tên hàng hóa, dịch vụ", "ĐVT", "SL", "Đơn giá", "Thành tiền"]
    for hx, htxt in zip(col_x, headers):
        c.drawString(hx + 3, y, _pdf_text(htxt, unicode_ok))
    y -= 24

    c.setFillColorRGB(0.12, 0.14, 0.16)
    c.setFont(font_name, 9.5)
    for stt, desc, unit, qty, unit_price, line_total in items:
        c.drawString(col_x[0] + 4, y, str(stt))
        c.drawString(col_x[1] + 2, y, _pdf_text(desc[:42], unicode_ok))
        c.drawString(col_x[2] + 3, y, _pdf_text(unit, unicode_ok))
        c.drawString(col_x[3] + 6, y, str(qty))
        c.drawString(col_x[4] + 2, y, f"{unit_price:,}")
        c.drawString(col_x[5] + 2, y, f"{line_total:,}")
        c.setStrokeColorRGB(0.85, 0.88, 0.9)
        c.line(48, y - 6, w - 48, y - 6)
        y -= 22

    # Totals block
    y -= 16
    totals = [
        ("Cộng tiền hàng:", f"{subtotal_vnd:,} VND", 10.5),
        (f"Thuế suất GTGT: {vat_label}   Tiền thuế GTGT:", f"{vat_vnd:,} VND", 10.5),
        ("Tổng cộng tiền thanh toán:", f"{total_vnd:,} VND", 11.5),
    ]
    for label, val, size in totals:
        c.setFont(font_name, size)
        c.drawString(48, y, _pdf_text(f"{label} {val}", unicode_ok))
        y -= 22

    c.setFont(font_name, 9.5)
    c.setFillColorRGB(0.28, 0.34, 0.4)
    c.drawString(48, y - 4, _pdf_text(f"Số tiền viết bằng chữ: {amount_in_words}", unicode_ok))

    # Footer note
    c.setFont(font_name, 8.5)
    c.drawString(
        48,
        74,
        _pdf_text("Dữ liệu mẫu ẩn danh phục vụ thử nghiệm Verune — không có giá trị thanh toán/thuế.", unicode_ok),
    )
    c.showPage()
    c.save()
    return buf.getvalue()


def _load_pil_fonts(lg: int = 30, md: int = 23) -> tuple[ImageFont.ImageFont, ImageFont.ImageFont]:
    ttf = _find_ttf_font_path()
    if ttf:
        try:
            return ImageFont.truetype(ttf, lg), ImageFont.truetype(ttf, md)
        except Exception:
            pass
    default = ImageFont.load_default()
    return default, default


def _build_scanned_png(
    *,
    invoice_number: str,
    invoice_series: str,
    issue_date: str,
    seller_name: str,
    seller_tax_code: str,
    buyer_tax_code: str,
    subtotal_vnd: int,
    vat_vnd: int,
    total_vnd: int,
) -> bytes:
    img = Image.new("RGB", (1100, 720), color=(248, 248, 246))
    draw = ImageDraw.Draw(img)
    font_lg, font_md = _load_pil_fonts(28, 22)

    text_lines = [
        "HÓA ĐƠN GIÁ TRỊ GIA TĂNG (BẢN SCAN)",
        f"Số hóa đơn: {invoice_number}",
        f"Ký hiệu: {invoice_series}",
        f"Ngày lập: {issue_date}",
        f"Đơn vị bán hàng: {seller_name}",
        f"MST: {seller_tax_code}",
        f"MST bên mua: {buyer_tax_code}",
        f"Cộng tiền hàng: {subtotal_vnd:,}",
        f"Tiền thuế GTGT: {vat_vnd:,}",
        f"Tổng cộng tiền thanh toán: {total_vnd:,}",
    ]
    draw.text((48, 42), text_lines[0], fill=(20, 20, 20), font=font_lg)
    y = 104
    for line in text_lines[1:]:
        draw.text((48, y), line, fill=(32, 32, 32), font=font_md)
        y += 52

    buf = io.BytesIO()
    img.save(buf, format="PNG")
    return buf.getvalue()


def _render_edu_scan_image(
    *,
    invoice_number: str,
    invoice_series: str,
    issue_date: str,
    seller_name: str,
    seller_tax_code: str,
    buyer_tax_code: str,
    item_desc: str,
    subtotal_vnd: int,
    vat_label: str,
    vat_vnd: int,
    total_vnd: int,
    bg_color: tuple[int, int, int] = (249, 249, 246),
    fg_color: tuple[int, int, int] = (18, 22, 26),
    size: tuple[int, int] = (1220, 860),
) -> Image.Image:
    img = Image.new("RGB", size, color=bg_color)
    draw = ImageDraw.Draw(img)
    font_lg, font_md = _load_pil_fonts(32, 24)
    # Minimalist border frame
    draw.rectangle([28, 28, size[0] - 28, size[1] - 28], outline=(160, 170, 180), width=2)
    lines = [
        ("HÓA ĐƠN GIÁ TRỊ GIA TĂNG (ĐÀO TẠO)", font_lg),
        (f"Số hóa đơn: {invoice_number}", font_md),
        (f"Ký hiệu: {invoice_series}", font_md),
        (f"Ngày lập: {issue_date}", font_md),
        (f"Đơn vị bán hàng: {seller_name}", font_md),
        (f"MST: {seller_tax_code}", font_md),
        (f"MST bên mua: {buyer_tax_code}", font_md),
        (f"Nội dung: {item_desc}", font_md),
        (f"Cộng tiền hàng: {subtotal_vnd:,}", font_md),
        (f"Tiền thuế GTGT ({vat_label}): {vat_vnd:,}", font_md),
        (f"Tổng cộng tiền thanh toán: {total_vnd:,}", font_md),
    ]
    y = 64
    for idx, (text, fnt) in enumerate(lines):
        draw.text((62, y), text, fill=fg_color, font=fnt)
        y += 64 + (16 if idx == 0 else 0)
    return img


def _build_tilted_creased_scan_pdf(
    *,
    invoice_number: str,
    invoice_series: str,
    issue_date: str,
    seller_name: str,
    seller_tax_code: str,
    buyer_tax_code: str,
    item_desc: str,
    subtotal_vnd: int,
    vat_label: str,
    vat_vnd: int,
    total_vnd: int,
) -> bytes:
    """Create a realistic scanned PDF with -3.5° skew and a horizontal paper fold shadow."""
    img = _render_edu_scan_image(
        invoice_number=invoice_number,
        invoice_series=invoice_series,
        issue_date=issue_date,
        seller_name=seller_name,
        seller_tax_code=seller_tax_code,
        buyer_tax_code=buyer_tax_code,
        item_desc=item_desc,
        subtotal_vnd=subtotal_vnd,
        vat_label=vat_label,
        vat_vnd=vat_vnd,
        total_vnd=total_vnd,
    )
    arr = np.array(img, dtype=np.float32)
    h, w, _ = arr.shape
    # Diagonal subtle lighting gradient + soft center crease shadow
    y_idx = np.linspace(0.0, 1.0, h)[:, None]
    x_idx = np.linspace(0.0, 1.0, w)[None, :]
    illum = 1.0 - 0.14 * x_idx - 0.08 * y_idx
    crease = 0.24 * np.exp(-((y_idx - 0.50) ** 2) / (2 * 0.022 ** 2))
    shade = np.clip(illum - crease, 0.58, 1.0)[:, :, None]
    degraded = np.clip(arr * shade, 0, 255).astype(np.uint8)
    skewed = Image.fromarray(degraded).rotate(-3.5, expand=True, fillcolor=(232, 232, 228))

    png_buf = io.BytesIO()
    skewed.save(png_buf, format="PNG")
    png_buf.seek(0)

    pdf_buf = io.BytesIO()
    c = canvas.Canvas(pdf_buf, pagesize=A4)
    pw, ph = A4
    aspect = skewed.height / max(1, skewed.width)
    draw_w = pw - 36
    draw_h = min(ph - 60, draw_w * aspect)
    c.drawImage(ImageReader(png_buf), 18, ph - draw_h - 30, width=draw_w, height=draw_h)
    c.showPage()
    c.save()
    return pdf_buf.getvalue()


def _build_rotated_90_png(
    *,
    invoice_number: str,
    invoice_series: str,
    issue_date: str,
    seller_name: str,
    seller_tax_code: str,
    buyer_tax_code: str,
    item_desc: str,
    subtotal_vnd: int,
    vat_label: str,
    vat_vnd: int,
    total_vnd: int,
) -> bytes:
    img = _render_edu_scan_image(
        invoice_number=invoice_number,
        invoice_series=invoice_series,
        issue_date=issue_date,
        seller_name=seller_name,
        seller_tax_code=seller_tax_code,
        buyer_tax_code=buyer_tax_code,
        item_desc=item_desc,
        subtotal_vnd=subtotal_vnd,
        vat_label=vat_label,
        vat_vnd=vat_vnd,
        total_vnd=total_vnd,
    )
    rotated = img.rotate(90, expand=True, fillcolor=(248, 248, 246))
    buf = io.BytesIO()
    rotated.save(buf, format="PNG")
    return buf.getvalue()


def _build_low_contrast_fraud_png(
    *,
    invoice_number: str,
    invoice_series: str,
    issue_date: str,
    seller_name: str,
    seller_tax_code: str,
    buyer_tax_code: str,
    item_desc: str,
    subtotal_vnd: int,
    vat_label: str,
    vat_vnd: int,
    total_vnd: int,
) -> bytes:
    img = _render_edu_scan_image(
        invoice_number=invoice_number,
        invoice_series=invoice_series,
        issue_date=issue_date,
        seller_name=seller_name,
        seller_tax_code=seller_tax_code,
        buyer_tax_code=buyer_tax_code,
        item_desc=item_desc,
        subtotal_vnd=subtotal_vnd,
        vat_label=vat_label,
        vat_vnd=vat_vnd,
        total_vnd=total_vnd,
        bg_color=(214, 212, 204),
        fg_color=(98, 98, 94),
    )
    rng = np.random.default_rng(42)
    arr = np.array(img, dtype=np.float32)
    noise = rng.normal(0.0, 9.0, size=arr.shape)
    noisy = Image.fromarray(np.clip(arr + noise, 0, 255).astype(np.uint8)).filter(
        ImageFilter.GaussianBlur(radius=0.9)
    )
    buf = io.BytesIO()
    noisy.save(buf, format="PNG")
    return buf.getvalue()


def _make_sample(
    *,
    id: str,
    titleVi: str,
    subtitleVi: str,
    titleEn: str,
    subtitleEn: str,
    category: Literal["clean", "mismatch", "fraud"],
    filename: str,
    mimeType: str,
    expectedSubtotalVnd: int,
    expectedVatVnd: int,
    expectedTotalVnd: int,
    vendorTaxCode: str,
    buyerTaxCode: str,
    featured: bool,
    format: SampleFormat,
    group: SampleGroup,
    difficulty: SampleDifficulty,
    tags: list[str],
    invoiceNumber: str,
    invoiceSeries: str,
    issueDate: str,
    content: bytes,
) -> GeneratedDemoSample:
    return GeneratedDemoSample(
        descriptor=DemoSampleDescriptor(
            id=id,
            titleVi=titleVi,
            subtitleVi=subtitleVi,
            titleEn=titleEn,
            subtitleEn=subtitleEn,
            category=category,
            filename=filename,
            mimeType=mimeType,
            expectedSubtotalVnd=expectedSubtotalVnd,
            expectedVatVnd=expectedVatVnd,
            expectedTotalVnd=expectedTotalVnd,
            vendorTaxCode=vendorTaxCode,
            buyerTaxCode=buyerTaxCode,
            featured=featured,
            format=format,
            group=group,
            difficulty=difficulty,
            tags=tags,
            fileSizeBytes=len(content),
            invoiceNumber=invoiceNumber,
            invoiceSeries=invoiceSeries,
            issueDate=issueDate,
        ),
        content=content,
    )


def get_demo_samples() -> dict[str, GeneratedDemoSample]:
    global _CACHE
    if _CACHE is not None:
        return _CACHE

    items: list[GeneratedDemoSample] = []

    # ── Group 1: 4 Core featured samples (exact legacy IDs preserved for smoke/E2E) ──
    items.append(
        _make_sample(
            id="SAMPLE_CLEAN_XML",
            titleVi="Hóa đơn điện tử NĐ123 chuẩn (Khớp 8 trường)",
            subtitleVi="XML có chữ ký số hợp lệ, MST mod-11 đúng, khớp 100% số tiền dự kiến.",
            titleEn="Clean Decree 123 Signed XML (8/8 Match)",
            subtitleEn="Valid XMLDSig e-invoice with Mod-11 tax code matching all 8 expected fields.",
            category="clean",
            filename="INV-2026-0101-clean.xml",
            mimeType="application/xml",
            expectedSubtotalVnd=20_000_000,
            expectedVatVnd=2_000_000,
            expectedTotalVnd=22_000_000,
            vendorTaxCode="0312456782",
            buyerTaxCode=_ANON_BUYER_B2B_MST,
            featured=True,
            format="xml",
            group="core",
            difficulty="standard",
            tags=["NĐ123", "VAT 10%", "Khớp 8/8"],
            invoiceNumber="00000101",
            invoiceSeries="1C26TVR",
            issueDate="2026-12-20",
            content=_build_nd123_xml(
                invoice_number="00000101",
                invoice_series="1C26TVR",
                issue_date="2026-12-20",
                seller_name="Công ty TNHH Thiết Bị Văn Phòng Minh An",
                seller_tax_code="0312456782",
                buyer_name="Verune Enterprise",
                buyer_tax_code=_ANON_BUYER_B2B_MST,
                subtotal_vnd=20_000_000,
                vat_vnd=2_000_000,
                total_vnd=22_000_000,
                signed=True,
            ),
        )
    )

    items.append(
        _make_sample(
            id="SAMPLE_AMOUNT_MISMATCH_PDF",
            titleVi="Hóa đơn PDF lệch tổng tiền vượt dung sai",
            subtitleVi="PDF vector trích xuất tự động, phát hiện tổng thanh toán cao hơn 1.650.000đ.",
            titleEn="Amount Variance Vector PDF",
            subtitleEn="Vector PDF showing total payment 1,650,000 VND above expected tolerance.",
            category="mismatch",
            filename="INV-2026-0102-mismatch.pdf",
            mimeType="application/pdf",
            expectedSubtotalVnd=15_000_000,
            expectedVatVnd=1_500_000,
            expectedTotalVnd=16_500_000,
            vendorTaxCode="0312456782",
            buyerTaxCode=_ANON_BUYER_B2B_MST,
            featured=True,
            format="pdf",
            group="core",
            difficulty="standard",
            tags=["PDF Vector", "Lệch tiền", "Dung sai"],
            invoiceNumber="00000102",
            invoiceSeries="1C26TVR",
            issueDate="2026-12-21",
            content=_build_vector_pdf(
                invoice_number="00000102",
                invoice_series="1C26TVR",
                issue_date="2026-12-21",
                seller_name="Công ty TNHH Thiết Bị Văn Phòng Minh An",
                seller_tax_code="0312456782",
                buyer_name="Verune Enterprise",
                buyer_tax_code=_ANON_BUYER_B2B_MST,
                subtotal_vnd=16_500_000,
                vat_vnd=1_650_000,
                total_vnd=18_150_000,
            ),
        )
    )

    items.append(
        _make_sample(
            id="SAMPLE_MISSING_SIG_XML",
            titleVi="Hóa đơn XML thiếu chữ ký số & sai công thức VAT",
            subtitleVi="Fraud Shield phát hiện thiếu thẻ DSCKS/Signature và cộng sai tổng tiền.",
            titleEn="Unsigned XML & Broken VAT Formula",
            subtitleEn="Triggers MISSING_DIGITAL_SIGNATURE and VAT_FORMULA_MISMATCH alerts.",
            category="fraud",
            filename="INV-2026-0103-unsigned.xml",
            mimeType="application/xml",
            expectedSubtotalVnd=12_000_000,
            expectedVatVnd=1_200_000,
            expectedTotalVnd=13_200_000,
            vendorTaxCode="0312456782",
            buyerTaxCode=_ANON_BUYER_B2B_MST,
            featured=True,
            format="xml",
            group="core",
            difficulty="standard",
            tags=["Thiếu chữ ký", "Sai VAT", "Fraud Shield"],
            invoiceNumber="00000103",
            invoiceSeries="1C26TVR",
            issueDate="2026-12-22",
            content=_build_nd123_xml(
                invoice_number="00000103",
                invoice_series="1C26TVR",
                issue_date="2026-12-22",
                seller_name="Công ty TNHH Thiết Bị Văn Phòng Minh An",
                seller_tax_code="0312456782",
                buyer_name="Verune Enterprise",
                buyer_tax_code=_ANON_BUYER_B2B_MST,
                subtotal_vnd=12_000_000,
                vat_vnd=1_200_000,
                total_vnd=13_900_000,
                signed=False,
            ),
        )
    )

    items.append(
        _make_sample(
            id="SAMPLE_RISKY_MST_SCAN",
            titleVi="Ảnh scan hóa đơn: MST sai mod-11 & thuộc Watchlist",
            subtitleVi="Chạy OCR Tesseract trên ảnh scan và kích hoạt cảnh báo Fraud Shield.",
            titleEn="Scanned PNG: Invalid Mod-11 & Watchlist Tax ID",
            subtitleEn="Tesseract OCR extracts the image and triggers critical Fraud Shield flags.",
            category="fraud",
            filename="INV-2026-0104-risky-mst.png",
            mimeType="image/png",
            expectedSubtotalVnd=8_000_000,
            expectedVatVnd=800_000,
            expectedTotalVnd=8_800_000,
            vendorTaxCode="0312456782",
            buyerTaxCode=_ANON_BUYER_B2B_MST,
            featured=True,
            format="png",
            group="core",
            difficulty="standard",
            tags=["OCR PNG", "Watchlist", "Sai MST"],
            invoiceNumber="00000104",
            invoiceSeries="1C26TVR",
            issueDate="2026-12-23",
            content=_build_scanned_png(
                invoice_number="00000104",
                invoice_series="1C26TVR",
                issue_date="2026-12-23",
                seller_name="Doanh nghiệp Rủi Ro Mẫu",
                seller_tax_code="0312345679",
                buyer_tax_code=_ANON_BUYER_B2B_MST,
                subtotal_vnd=8_000_000,
                vat_vnd=800_000,
                total_vnd=8_800_000,
            ),
        )
    )

    # ── Group 2: 5 XML NĐ123 v2.1.0 remixed from real anonymized training invoice ──
    items.append(
        _make_sample(
            id="SAMPLE_EDU_KCT_B2B_XML",
            titleVi="Đào tạo B2B — XML v2.1.0 KCT chuẩn (2 chữ ký NBan+CQT)",
            subtitleVi="Học phí khóa tiếng Nhật không chịu thuế (KCT), đầy đủ DLQRCode, MCCQT, THTTLTSuat và MST doanh nghiệp.",
            titleEn="B2B Training — XML v2.1.0 Exempt (Dual NBan+CQT Signatures)",
            subtitleEn="Full Decree 123 v2.1.0 tuition invoice (KCT) with DLQRCode, MCCQT, tax table and valid buyer tax code.",
            category="clean",
            filename="EDU-2026-0006-kct-b2b.xml",
            mimeType="application/xml",
            expectedSubtotalVnd=12_000_000,
            expectedVatVnd=0,
            expectedTotalVnd=12_000_000,
            vendorTaxCode=_ANON_EDU_MST,
            buyerTaxCode=_ANON_BUYER_B2B_MST,
            featured=False,
            format="xml",
            group="xml_nd123",
            difficulty="standard",
            tags=["NĐ123 v2.1.0", "KCT", "B2B", "2 chữ ký"],
            invoiceNumber="00000006",
            invoiceSeries="1C26TMT",
            issueDate="2026-05-21",
            content=_build_nd123_xml(
                invoice_number="00000006",
                invoice_series="1C26TMT",
                issue_date="2026-05-21",
                seller_name=_ANON_EDU_SELLER,
                seller_tax_code=_ANON_EDU_MST,
                seller_address=_ANON_EDU_ADDRESS,
                buyer_name=_ANON_BUYER_B2B,
                buyer_tax_code=_ANON_BUYER_B2B_MST,
                subtotal_vnd=12_000_000,
                vat_vnd=0,
                total_vnd=12_000_000,
                vat_rate_label="KCT",
                rich_v21=True,
                dual_cqt_signature=True,
                amount_in_words="Mười hai triệu đồng",
                lines=[
                    {
                        "lineNo": 1,
                        "description": "Học phí khóa học tiếng Nhật tháng 05/2026",
                        "unit": "Khóa",
                        "quantity": 1,
                        "unitPriceVnd": 12_000_000,
                        "vatRate": "KCT",
                        "lineTotalVnd": 12_000_000,
                        "vatAmountVnd": 0,
                    }
                ],
                signed=True,
            ),
        )
    )

    items.append(
        _make_sample(
            id="SAMPLE_EDU_B2C_CCCD_XML",
            titleVi="Đào tạo B2C — Cá nhân CCCD (thiếu MST bên mua)",
            subtitleVi="Minh họa hóa đơn gốc cá nhân có CCCDan + SDThoai nhưng thiếu MST công ty — Verune cảnh báo không đủ điều kiện khấu trừ B2B.",
            titleEn="B2C Personal Tuition — CCCD Only (Missing Buyer Tax Code)",
            subtitleEn="Mirrors individual tuition invoices with citizen ID & phone but no company tax ID — flagged during B2B matching.",
            category="mismatch",
            filename="EDU-2026-0007-b2c-cccd.xml",
            mimeType="application/xml",
            expectedSubtotalVnd=12_000_000,
            expectedVatVnd=0,
            expectedTotalVnd=12_000_000,
            vendorTaxCode=_ANON_EDU_MST,
            buyerTaxCode=_ANON_BUYER_B2B_MST,
            featured=False,
            format="xml",
            group="xml_nd123",
            difficulty="standard",
            tags=["B2C", "CCCD", "Thiếu MST mua", "KCT"],
            invoiceNumber="00000007",
            invoiceSeries="1C26TMT",
            issueDate="2026-05-22",
            content=_build_nd123_xml(
                invoice_number="00000007",
                invoice_series="1C26TMT",
                issue_date="2026-05-22",
                seller_name=_ANON_EDU_SELLER,
                seller_tax_code=_ANON_EDU_MST,
                seller_address=_ANON_EDU_ADDRESS,
                buyer_name=_ANON_BUYER_B2C_NAME,
                buyer_tax_code="",
                omit_buyer_tax_code=True,
                buyer_phone=_ANON_BUYER_B2C_PHONE,
                buyer_cccd=_ANON_BUYER_B2C_CCCD,
                subtotal_vnd=12_000_000,
                vat_vnd=0,
                total_vnd=12_000_000,
                vat_rate_label="KCT",
                rich_v21=True,
                dual_cqt_signature=True,
                amount_in_words="Mười hai triệu đồng",
                lines=[
                    {
                        "lineNo": 1,
                        "description": "Học phí khóa học tiếng Nhật giao tiếp tháng 05/2026",
                        "unit": "Khóa",
                        "quantity": 1,
                        "unitPriceVnd": 12_000_000,
                        "vatRate": "KCT",
                        "lineTotalVnd": 12_000_000,
                        "vatAmountVnd": 0,
                    }
                ],
                signed=True,
            ),
        )
    )

    items.append(
        _make_sample(
            id="SAMPLE_EDU_MULTI_LINE_VAT8_XML",
            titleVi="Đào tạo đa dòng hàng — VAT 8% + Chiết khấu thương mại",
            subtitleVi="3 hạng mục khóa học/giáo trình áp dụng thuế 8% và chiết khấu TTCKTMai 1.000.000đ cân bằng chính xác ±2đ.",
            titleEn="Multi-Line Training — 8% VAT & Commercial Discount",
            subtitleEn="3 training/material line items with 8% VAT and 1,000,000 VND TTCKTMai discount balanced cleanly.",
            category="clean",
            filename="EDU-2026-0008-multiline-vat8.xml",
            mimeType="application/xml",
            expectedSubtotalVnd=20_000_000,
            expectedVatVnd=1_520_000,
            expectedTotalVnd=20_520_000,
            vendorTaxCode=_ANON_EDU_MST,
            buyerTaxCode=_ANON_BUYER_B2B_MST,
            featured=False,
            format="xml",
            group="xml_nd123",
            difficulty="standard",
            tags=["Đa dòng", "VAT 8%", "Chiết khấu"],
            invoiceNumber="00000008",
            invoiceSeries="1C26TMT",
            issueDate="2026-06-05",
            content=_build_nd123_xml(
                invoice_number="00000008",
                invoice_series="1C26TMT",
                issue_date="2026-06-05",
                seller_name=_ANON_EDU_SELLER,
                seller_tax_code=_ANON_EDU_MST,
                seller_address=_ANON_EDU_ADDRESS,
                buyer_name=_ANON_BUYER_B2B,
                buyer_tax_code=_ANON_BUYER_B2B_MST,
                subtotal_vnd=20_000_000,
                discount_total_vnd=1_000_000,
                vat_vnd=1_520_000,
                total_vnd=20_520_000,
                vat_rate=8.0,
                rich_v21=True,
                dual_cqt_signature=True,
                amount_in_words="Hai mươi triệu năm trăm hai mươi nghìn đồng",
                lines=[
                    {
                        "lineNo": 1,
                        "sku": "KH-JP01",
                        "description": "Khóa đào tạo tiếng Nhật N3 doanh nghiệp",
                        "unit": "Khóa",
                        "quantity": 1,
                        "unitPriceVnd": 12_000_000,
                        "vatRate": "8%",
                        "lineTotalVnd": 12_000_000,
                        "vatAmountVnd": 960_000,
                    },
                    {
                        "lineNo": 2,
                        "sku": "GT-JP01",
                        "description": "Bộ giáo trình & tài liệu luyện thi N3",
                        "unit": "Bộ",
                        "quantity": 2,
                        "unitPriceVnd": 2_000_000,
                        "vatRate": "8%",
                        "lineTotalVnd": 4_000_000,
                        "vatAmountVnd": 320_000,
                    },
                    {
                        "lineNo": 3,
                        "sku": "KT-JP01",
                        "description": "Lệ phí thi đánh giá năng lực nội bộ",
                        "unit": "Lượt",
                        "quantity": 2,
                        "unitPriceVnd": 2_000_000,
                        "vatRate": "8%",
                        "lineTotalVnd": 4_000_000,
                        "vatAmountVnd": 240_000,
                    },
                ],
                signed=True,
            ),
        )
    )

    items.append(
        _make_sample(
            id="SAMPLE_EDU_ADJUSTMENT_ND123_XML",
            titleVi="Hóa đơn điều chỉnh giảm NĐ123 Điều 19 (TCHDon=2)",
            subtitleVi="Hóa đơn điều chỉnh giảm học phí gắn TTHDLQuan tham chiếu hóa đơn 00000006 — kiểm tra xử lý số âm.",
            titleEn="Decree 123 Art. 19 Adjustment Invoice (TCHDon=2)",
            subtitleEn="Tuition reduction adjustment referencing original invoice #00000006 with negative line amounts.",
            category="mismatch",
            filename="EDU-2026-0009-adjustment-d19.xml",
            mimeType="application/xml",
            expectedSubtotalVnd=12_000_000,
            expectedVatVnd=0,
            expectedTotalVnd=12_000_000,
            vendorTaxCode=_ANON_EDU_MST,
            buyerTaxCode=_ANON_BUYER_B2B_MST,
            featured=False,
            format="xml",
            group="xml_nd123",
            difficulty="hard",
            tags=["Điều chỉnh Đ19", "Số âm", "TCHDon=2"],
            invoiceNumber="00000009",
            invoiceSeries="1C26TMT",
            issueDate="2026-06-15",
            content=_build_nd123_xml(
                invoice_number="00000009",
                invoice_series="1C26TMT",
                issue_date="2026-06-15",
                seller_name=_ANON_EDU_SELLER,
                seller_tax_code=_ANON_EDU_MST,
                seller_address=_ANON_EDU_ADDRESS,
                buyer_name=_ANON_BUYER_B2B,
                buyer_tax_code=_ANON_BUYER_B2B_MST,
                subtotal_vnd=-2_000_000,
                vat_vnd=0,
                total_vnd=-2_000_000,
                vat_rate_label="KCT",
                rich_v21=True,
                dual_cqt_signature=True,
                adjustment_ref={
                    "series": "1C26TMT",
                    "number": "00000006",
                    "issueDate": "2026-05-21",
                    "reason": "Điều chỉnh giảm học phí do chuyển gói học theo thỏa thuận",
                },
                amount_in_words="Giảm hai triệu đồng",
                lines=[
                    {
                        "lineNo": 1,
                        "description": "Điều chỉnh giảm học phí khóa học tiếng Nhật tháng 05/2026",
                        "unit": "Khóa",
                        "quantity": -1,
                        "unitPriceVnd": 2_000_000,
                        "vatRate": "KCT",
                        "lineTotalVnd": -2_000_000,
                        "vatAmountVnd": 0,
                    }
                ],
                signed=True,
            ),
        )
    )

    items.append(
        _make_sample(
            id="SAMPLE_EDU_TAMPERED_VAT_XML",
            titleVi="XML đào tạo bị sửa khống tổng tiền & xóa chữ ký số",
            subtitleVi="Kịch bản gian lận: bị xóa thẻ DSCKS và nâng khống tổng thanh toán +2.400.000đ so với tiền hàng.",
            titleEn="Tampered Training XML & Stripped Signature",
            subtitleEn="Fraud scenario: DSCKS removed and total inflated by +2,400,000 VND above subtotal.",
            category="fraud",
            filename="EDU-2026-0010-tampered-fraud.xml",
            mimeType="application/xml",
            expectedSubtotalVnd=12_000_000,
            expectedVatVnd=0,
            expectedTotalVnd=12_000_000,
            vendorTaxCode=_ANON_EDU_MST,
            buyerTaxCode=_ANON_BUYER_B2B_MST,
            featured=False,
            format="xml",
            group="xml_nd123",
            difficulty="standard",
            tags=["Sửa khống", "Thiếu chữ ký", "Fraud Shield"],
            invoiceNumber="00000010",
            invoiceSeries="1C26TMT",
            issueDate="2026-06-20",
            content=_build_nd123_xml(
                invoice_number="00000010",
                invoice_series="1C26TMT",
                issue_date="2026-06-20",
                seller_name=_ANON_EDU_SELLER,
                seller_tax_code=_ANON_EDU_MST,
                seller_address=_ANON_EDU_ADDRESS,
                buyer_name=_ANON_BUYER_B2B,
                buyer_tax_code=_ANON_BUYER_B2B_MST,
                subtotal_vnd=12_000_000,
                vat_vnd=0,
                total_vnd=14_400_000,
                vat_rate_label="KCT",
                rich_v21=True,
                amount_in_words="Mười bốn triệu bốn trăm nghìn đồng",
                lines=[
                    {
                        "lineNo": 1,
                        "description": "Học phí khóa học tiếng Nhật nâng cao tháng 06/2026",
                        "unit": "Khóa",
                        "quantity": 1,
                        "unitPriceVnd": 12_000_000,
                        "vatRate": "KCT",
                        "lineTotalVnd": 12_000_000,
                        "vatAmountVnd": 0,
                    }
                ],
                signed=False,
            ),
        )
    )

    # ── Group 3: 3 PDF Display & Layouts ──
    items.append(
        _make_sample(
            id="SAMPLE_EDU_DISPLAY_CLEAN_PDF",
            titleVi="PDF thể hiện NĐ123 — Khóa học KCT (ngày tiếng Việt dài)",
            subtitleVi="Bố cục hóa đơn thể hiện chuẩn có khung, bảng hàng và chuỗi ngày 'Ngày 21 tháng 05 năm 2026' để test Union BBox.",
            titleEn="Decree 123 Display PDF — KCT Course (Long VN Date)",
            subtitleEn="Structured PDF layout with borders, item table, and Vietnamese long date for Union BBox extraction.",
            category="clean",
            filename="EDU-2026-0011-display-kct.pdf",
            mimeType="application/pdf",
            expectedSubtotalVnd=12_000_000,
            expectedVatVnd=0,
            expectedTotalVnd=12_000_000,
            vendorTaxCode=_ANON_EDU_MST,
            buyerTaxCode=_ANON_BUYER_B2B_MST,
            featured=False,
            format="pdf",
            group="pdf_layout",
            difficulty="standard",
            tags=["PDF Thể hiện", "KCT", "Union BBox"],
            invoiceNumber="00000011",
            invoiceSeries="1C26TMT",
            issueDate="2026-05-21",
            content=_build_rich_display_pdf(
                invoice_number="00000011",
                invoice_series="1C26TMT",
                issue_date_long="Ngày 21 tháng 05 năm 2026",
                seller_name=_ANON_EDU_SELLER,
                seller_tax_code=_ANON_EDU_MST,
                seller_address=_ANON_EDU_ADDRESS,
                buyer_name=_ANON_BUYER_B2B,
                buyer_tax_code=_ANON_BUYER_B2B_MST,
                vat_label="KCT",
                items=[
                    (1, "Học phí khóa học tiếng Nhật tháng 05/2026", "Khóa", 1, 12_000_000, 12_000_000),
                ],
                subtotal_vnd=12_000_000,
                vat_vnd=0,
                total_vnd=12_000_000,
                amount_in_words="Mười hai triệu đồng",
            ),
        )
    )

    items.append(
        _make_sample(
            id="SAMPLE_EDU_MULTI_COURSE_VAT10_PDF",
            titleVi="PDF đào tạo doanh nghiệp — 3 hạng mục (VAT 10%)",
            subtitleVi="Hóa đơn PDF nhiều dòng gồm đào tạo AI, workshop thực hành và bộ tài liệu nội bộ (33.000.000đ).",
            titleEn="Corporate Training PDF — 3 Line Items (10% VAT)",
            subtitleEn="Multi-row display PDF covering AI training, workshop, and handbooks totaling 33,000,000 VND.",
            category="clean",
            filename="EDU-2026-0012-multicourse-vat10.pdf",
            mimeType="application/pdf",
            expectedSubtotalVnd=30_000_000,
            expectedVatVnd=3_000_000,
            expectedTotalVnd=33_000_000,
            vendorTaxCode=_ANON_EDU_MST,
            buyerTaxCode=_ANON_BUYER_B2B_MST,
            featured=False,
            format="pdf",
            group="pdf_layout",
            difficulty="standard",
            tags=["PDF Bảng hàng", "3 dòng", "VAT 10%"],
            invoiceNumber="00000012",
            invoiceSeries="1C26TMT",
            issueDate="2026-07-10",
            content=_build_rich_display_pdf(
                invoice_number="00000012",
                invoice_series="1C26TMT",
                issue_date_long="Ngày 10 tháng 07 năm 2026",
                seller_name=_ANON_EDU_SELLER,
                seller_tax_code=_ANON_EDU_MST,
                seller_address=_ANON_EDU_ADDRESS,
                buyer_name=_ANON_BUYER_B2B,
                buyer_tax_code=_ANON_BUYER_B2B_MST,
                vat_label="10%",
                items=[
                    (1, "Khóa đào tạo ứng dụng AI nội bộ", "Khóa", 1, 18_000_000, 18_000_000),
                    (2, "Workshop thực hành quy trình kế toán", "Buổi", 2, 4_500_000, 9_000_000),
                    (3, "Bộ tài liệu hướng dẫn chuẩn NĐ123", "Bộ", 3, 1_000_000, 3_000_000),
                ],
                subtotal_vnd=30_000_000,
                vat_vnd=3_000_000,
                total_vnd=33_000_000,
                amount_in_words="Ba mươi ba triệu đồng",
            ),
        )
    )

    items.append(
        _make_sample(
            id="SAMPLE_EDU_VAT0_DISAMBIG_PDF",
            titleVi="PDF VAT 0% — Tiền hàng bằng Tổng tiền (test Disambiguation)",
            subtitleVi="Ca khó kiểm thử thuật toán Line-Label Disambiguation khi subtotalVnd == totalVnd == 15.000.000đ.",
            titleEn="0% VAT PDF — Equal Subtotal & Total (Disambiguation Test)",
            subtitleEn="Tests Line-Label Disambiguation when subtotal equals total (15,000,000 VND) and VAT is 0.",
            category="clean",
            filename="EDU-2026-0013-vat0-disambig.pdf",
            mimeType="application/pdf",
            expectedSubtotalVnd=15_000_000,
            expectedVatVnd=0,
            expectedTotalVnd=15_000_000,
            vendorTaxCode=_ANON_EDU_MST,
            buyerTaxCode=_ANON_BUYER_B2B_MST,
            featured=False,
            format="pdf",
            group="pdf_layout",
            difficulty="hard",
            tags=["VAT 0%", "Disambiguation", "PDF"],
            invoiceNumber="00000013",
            invoiceSeries="1C26TMT",
            issueDate="2026-08-03",
            content=_build_rich_display_pdf(
                invoice_number="00000013",
                invoice_series="1C26TMT",
                issue_date_long="Ngày 03 tháng 08 năm 2026",
                seller_name=_ANON_EDU_SELLER,
                seller_tax_code=_ANON_EDU_MST,
                seller_address=_ANON_EDU_ADDRESS,
                buyer_name=_ANON_BUYER_B2B,
                buyer_tax_code=_ANON_BUYER_B2B_MST,
                vat_label="0%",
                items=[
                    (1, "Dịch vụ đào tạo từ xa xuất khẩu phần mềm", "Khóa", 1, 15_000_000, 15_000_000),
                ],
                subtotal_vnd=15_000_000,
                vat_vnd=0,
                total_vnd=15_000_000,
                amount_in_words="Mười lăm triệu đồng",
            ),
        )
    )

    # ── Group 4: 4 Hard Scan Variants ──
    items.append(
        _make_sample(
            id="SAMPLE_EDU_SCAN_CLEAN_PNG",
            titleVi="Ảnh scan PNG rõ nét — Hóa đơn khóa học",
            subtitleVi="Ảnh chụp phẳng độ tương phản cao, kiểm chứng OCR Tesseract tiếng Việt + tọa độ BBox chuẩn.",
            titleEn="Crisp Scanned PNG — Course Tuition Invoice",
            subtitleEn="Flat high-contrast scan ideal for verifying Vietnamese Tesseract OCR and BBox alignment.",
            category="clean",
            filename="EDU-2026-0014-scan-clean.png",
            mimeType="image/png",
            expectedSubtotalVnd=12_000_000,
            expectedVatVnd=0,
            expectedTotalVnd=12_000_000,
            vendorTaxCode=_ANON_EDU_MST,
            buyerTaxCode=_ANON_BUYER_B2B_MST,
            featured=False,
            format="png",
            group="scan_hard",
            difficulty="standard",
            tags=["Scan PNG", "Rõ nét", "KCT"],
            invoiceNumber="00000014",
            invoiceSeries="1C26TMT",
            issueDate="2026-09-01",
            content=(lambda img: (buf := io.BytesIO(), img.save(buf, format="PNG"), buf.getvalue())[2])(
                _render_edu_scan_image(
                    invoice_number="00000014",
                    invoice_series="1C26TMT",
                    issue_date="2026-09-01",
                    seller_name=_ANON_EDU_SELLER,
                    seller_tax_code=_ANON_EDU_MST,
                    buyer_tax_code=_ANON_BUYER_B2B_MST,
                    item_desc="Học phí khóa học tiếng Nhật tháng 09/2026",
                    subtotal_vnd=12_000_000,
                    vat_label="KCT",
                    vat_vnd=0,
                    total_vnd=12_000_000,
                )
            ),
        )
    )

    items.append(
        _make_sample(
            id="SAMPLE_EDU_SCAN_TILT_CREASE_PDF",
            titleVi="PDF scan nghiêng -3.5° + nếp gấp đổ bóng",
            subtitleVi="Thử thách tiền xử lý ảnh: tự động căn phẳng ánh sáng (ILLUMINATION_FLATTENED) và xoay thẳng (AUTO_DESKEWED).",
            titleEn="Skewed -3.5° & Creased Shadow Scan PDF",
            subtitleEn="Challenges illumination flattening and automatic deskewing before OCR extraction.",
            category="clean",
            filename="EDU-2026-0015-scan-tilt-crease.pdf",
            mimeType="application/pdf",
            expectedSubtotalVnd=12_000_000,
            expectedVatVnd=0,
            expectedTotalVnd=12_000_000,
            vendorTaxCode=_ANON_EDU_MST,
            buyerTaxCode=_ANON_BUYER_B2B_MST,
            featured=False,
            format="pdf",
            group="scan_hard",
            difficulty="hard",
            tags=["Scan khó", "Nghiêng -3.5°", "Nếp gấp"],
            invoiceNumber="00000015",
            invoiceSeries="1C26TMT",
            issueDate="2026-09-12",
            content=_build_tilted_creased_scan_pdf(
                invoice_number="00000015",
                invoice_series="1C26TMT",
                issue_date="2026-09-12",
                seller_name=_ANON_EDU_SELLER,
                seller_tax_code=_ANON_EDU_MST,
                buyer_tax_code=_ANON_BUYER_B2B_MST,
                item_desc="Học phí khóa học tiếng Nhật tháng 09/2026",
                subtotal_vnd=12_000_000,
                vat_label="KCT",
                vat_vnd=0,
                total_vnd=12_000_000,
            ),
        )
    )

    items.append(
        _make_sample(
            id="SAMPLE_EDU_SCAN_ROTATED_90_PNG",
            titleVi="Ảnh chụp PNG xoay ngang 90° (điện thoại)",
            subtitleVi="Kiểm chứng bộ phát hiện hướng OSD tự động xoay thẳng ảnh chụp dọc/ngang trước khi chạy OCR.",
            titleEn="90° Rotated Phone Capture PNG",
            subtitleEn="Tests OSD auto-rotation recovery on sideways mobile-captured invoices.",
            category="clean",
            filename="EDU-2026-0016-scan-rotated90.png",
            mimeType="image/png",
            expectedSubtotalVnd=12_000_000,
            expectedVatVnd=0,
            expectedTotalVnd=12_000_000,
            vendorTaxCode=_ANON_EDU_MST,
            buyerTaxCode=_ANON_BUYER_B2B_MST,
            featured=False,
            format="png",
            group="scan_hard",
            difficulty="hard",
            tags=["Scan khó", "Xoay 90°", "OSD"],
            invoiceNumber="00000016",
            invoiceSeries="1C26TMT",
            issueDate="2026-10-02",
            content=_build_rotated_90_png(
                invoice_number="00000016",
                invoice_series="1C26TMT",
                issue_date="2026-10-02",
                seller_name=_ANON_EDU_SELLER,
                seller_tax_code=_ANON_EDU_MST,
                buyer_tax_code=_ANON_BUYER_B2B_MST,
                item_desc="Học phí khóa học tiếng Nhật tháng 10/2026",
                subtotal_vnd=12_000_000,
                vat_label="KCT",
                vat_vnd=0,
                total_vnd=12_000_000,
            ),
        )
    )

    items.append(
        _make_sample(
            id="SAMPLE_EDU_SCAN_LOW_CONTRAST_FRAUD_PNG",
            titleVi="Ảnh scan mờ tương phản thấp + MST rủi ro Watchlist",
            subtitleVi="Ca cực khó: nhiễu Gaussian + mờ mực in, dùng để test chế độ Quét sâu VLM rescue và cảnh báo Fraud Shield.",
            titleEn="Low-Contrast Blurry Scan PNG + Watchlist Tax ID",
            subtitleEn="Extreme stress test with ink blur, Gaussian noise, and invalid Mod-11 Watchlist tax code.",
            category="fraud",
            filename="EDU-2026-0017-scan-blur-fraud.png",
            mimeType="image/png",
            expectedSubtotalVnd=12_000_000,
            expectedVatVnd=0,
            expectedTotalVnd=12_000_000,
            vendorTaxCode=_ANON_EDU_MST,
            buyerTaxCode=_ANON_BUYER_B2B_MST,
            featured=False,
            format="png",
            group="scan_hard",
            difficulty="extreme",
            tags=["Cực khó", "Mờ/Nhiễu", "Watchlist"],
            invoiceNumber="00000017",
            invoiceSeries="1C26TMT",
            issueDate="2026-10-18",
            content=_build_low_contrast_fraud_png(
                invoice_number="00000017",
                invoice_series="1C26TMT",
                issue_date="2026-10-18",
                seller_name="Đơn vị Đào Tạo Rủi Ro Mẫu",
                seller_tax_code="0312345679",
                buyer_tax_code=_ANON_BUYER_B2B_MST,
                item_desc="Học phí khóa đào tạo mô phỏng rủi ro",
                subtotal_vnd=12_000_000,
                vat_label="KCT",
                vat_vnd=0,
                total_vnd=12_000_000,
            ),
        )
    )

    _CACHE = {item.descriptor.id: item for item in items}
    return _CACHE


def build_demo_samples_zip(sample_ids: list[str]) -> tuple[bytes, list[str]]:
    """Bundle 1..30 unique demo sample files into an in-memory ZIP archive."""
    if not sample_ids:
        raise ValueError("At least one sample ID is required.")
    catalog = get_demo_samples()
    unique_ids: list[str] = []
    seen: set[str] = set()
    for raw_id in sample_ids:
        sid = raw_id.strip()
        if not sid or sid in seen:
            continue
        if sid not in catalog:
            raise KeyError(sid)
        seen.add(sid)
        unique_ids.append(sid)
    if not unique_ids:
        raise ValueError("At least one valid sample ID is required.")
    if len(unique_ids) > 30:
        raise ValueError("Maximum 30 sample files per archive.")

    buf = io.BytesIO()
    with zipfile.ZipFile(buf, mode="w", compression=zipfile.ZIP_DEFLATED) as zf:
        used_names: set[str] = set()
        for sid in unique_ids:
            sample = catalog[sid]
            arcname = os.path.basename(sample.descriptor.filename)
            if arcname in used_names:
                arcname = f"{sid}_{arcname}"
            used_names.add(arcname)
            zf.writestr(arcname, sample.content)
    return buf.getvalue(), unique_ids
