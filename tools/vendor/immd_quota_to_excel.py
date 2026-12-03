"""Download the Hong Kong Immigration Department quota preview into Excel."""

import argparse
import json
import subprocess
import sys
from datetime import date, datetime
from pathlib import Path
from tempfile import NamedTemporaryFile

from openpyxl import Workbook
from openpyxl.styles import Alignment, Font, PatternFill
from openpyxl.worksheet.table import Table, TableStyleInfo


ENDPOINT = "https://eservices.es2.immd.gov.hk/surgecontrolgate/ticket/getSituation"
URL = f"{ENDPOINT}?svcId=579&t=1796193576388&_=1796193576373"
DEFAULT_OUTPUT = Path(__file__).resolve().with_name("immd_quota_579.xlsx")
STATUS = {
    "quota-g": "尚有名额",
    "quota-y": "少量名额",
    "quota-r": "已满",
    "no-quotaR": "没有一般服务时段",
    "no-quotaK": "没有延长服务时段",
}


def read_payload(input_json: Path | None, *, url: str = URL) -> dict:
    if input_json is None:
        try:
            result = subprocess.run(
                ["curl", "--fail", "--silent", "--show-error", "--max-time", "20", url],
                check=True,
                capture_output=True,
            )
        except FileNotFoundError as error:
            raise ValueError("找不到 curl。请确认 curl 已安装并位于 PATH 中。") from error
        except subprocess.CalledProcessError as error:
            detail = error.stderr.decode("utf-8", errors="replace").strip()
            raise ValueError(f"下载配额失败（curl 退出码 {error.returncode}）。{detail}") from error
        body = result.stdout
    else:
        body = input_json.read_bytes()

    # The site can label its JSON response as XML. Parse the bytes as JSON.
    try:
        payload = json.loads(body)
    except (UnicodeDecodeError, json.JSONDecodeError) as error:
        raise ValueError("返回正文无法解析为 JSON。") from error
    if not isinstance(payload, dict) or not isinstance(payload.get("data"), list):
        raise ValueError("JSON 缺少配额记录数组 data。")
    return payload


def build_rows(payload: dict) -> list[tuple[date, str, str, str, str, str, str]]:
    offices = {office["officeId"]: office for office in payload.get("office", [])}
    rows = []
    for record in payload["data"]:
        office_id = record["officeId"]
        office = offices.get(office_id, {})
        office_name = (office.get("chs") or {}).get("officeName") or office_id
        regular = record["quotaR"]
        extended = record["quotaK"]
        day = datetime.strptime(record["date"], "%m/%d/%Y").date()
        rows.append(
            (day, office_id, office_name, STATUS.get(regular, regular),
             STATUS.get(extended, extended), regular, extended)
        )
    return sorted(rows, key=lambda row: (row[0], row[1]))


def save_workbook(payload: dict, rows: list[tuple], output: Path) -> None:
    workbook = Workbook()
    sheet = workbook.active
    sheet.title = "预约配额"
    sheet.sheet_view.showGridLines = False
    sheet.append(["人事登记办事处预约配额"])
    sheet["A1"].font = Font(name="Microsoft YaHei", size=14, bold=True, color="16324F")
    sheet.row_dimensions[1].height = 24
    sheet.append(["接口更新时间", payload.get("lastUpdateTime")])
    if sheet["B2"].value:
        try:
            sheet["B2"] = datetime.strptime(sheet["B2"].value, "%m/%d/%Y %H:%M:%S")
            sheet["B2"].number_format = "yyyy-mm-dd hh:mm:ss"
        except (TypeError, ValueError):
            sheet["B2"].data_type = "s"
    sheet.append([])
    sheet.append([
        "日期", "办事处代码", "办事处", "一般服务时段", "延长服务时段",
        "一般时段原始代码", "延长时段原始代码",
    ])
    for index, row in enumerate(rows, start=5):
        sheet.append(row)
        sheet.cell(index, 1).number_format = "yyyy-mm-dd"
        for cell in sheet[index][1:]:
            if isinstance(cell.value, str):
                cell.data_type = "s"

    for column, width in zip("ABCDEFG", (17, 24, 22, 20, 24, 22, 22)):
        sheet.column_dimensions[column].width = width
    for cell in sheet[4]:
        cell.font = Font(name="Microsoft YaHei", color="FFFFFF", bold=True)
        cell.fill = PatternFill("solid", fgColor="24496B")
        cell.alignment = Alignment(horizontal="center", vertical="center")
    sheet.row_dimensions[4].height = 22
    sheet.freeze_panes = "A5"

    if rows:
        table = Table(displayName="AppointmentQuota", ref=f"A4:G{sheet.max_row}")
        table.tableStyleInfo = TableStyleInfo(name="TableStyleMedium2", showRowStripes=True)
        sheet.add_table(table)

    output.parent.mkdir(parents=True, exist_ok=True)
    with NamedTemporaryFile(dir=output.parent, suffix=".xlsx", delete=False) as temp:
        staged_output = Path(temp.name)
    try:
        workbook.save(staged_output)
        staged_output.replace(output)
    finally:
        staged_output.unlink(missing_ok=True)


def main() -> int:
    parser = argparse.ArgumentParser(description="把入境事务处预约配额导出为 Excel。")
    parser.add_argument("--input-json", type=Path, help="使用本地保存的接口 JSON。")
    parser.add_argument("--output", type=Path, default=DEFAULT_OUTPUT, help="输出 .xlsx 的路径。")
    args = parser.parse_args()
    if args.output.suffix.lower() != ".xlsx":
        parser.error("--output 必须使用 .xlsx 扩展名。")

    try:
        payload = read_payload(args.input_json)
        rows = build_rows(payload)
        save_workbook(payload, rows, args.output)
    except (OSError, ValueError, KeyError, TypeError) as error:
        print(f"导出失败：{error}", file=sys.stderr)
        return 1

    print(f"已导出 {len(rows)} 条配额记录：{args.output.resolve()}")
    return 0


if __name__ == "__main__":
    raise SystemExit(main())
