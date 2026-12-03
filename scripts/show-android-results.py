"""Prints a short summary of Android instrumented test results (JUnit XML)."""
import glob
import sys
import xml.etree.ElementTree as ET

for path in glob.glob(sys.argv[1] + "/**/*.xml", recursive=True):
    root = ET.parse(path).getroot()
    print("tests", root.get("tests"), "failures", root.get("failures"), "errors", root.get("errors"))
    for case in root.iter("testcase"):
        bad = case.find("failure") if case.find("failure") is not None else case.find("error")
        name = case.get("classname").split(".")[-1] + "." + case.get("name")
        print(("FAIL " if bad is not None else "ok   ") + name, case.get("time"))
        if bad is not None:
            print((bad.text or "")[:3000])
