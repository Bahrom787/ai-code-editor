"""Starter files for new projects."""

TEMPLATES: dict[str, dict[str, str]] = {
    "empty": {"README.md": "# Новый проект\n"},
    "python": {
        "main.py": (
            'from utils import greet\n\n\n'
            'def main() -> None:\n'
            '    print(greet("мир"))\n\n\n'
            'if __name__ == "__main__":\n'
            '    main()\n'
        ),
        "utils.py": 'def greet(name: str) -> str:\n    return f"Привет, {name}!"\n',
        "tests/test_utils.py": (
            "import sys, os\n"
            "sys.path.insert(0, os.path.dirname(os.path.dirname(__file__)))\n\n"
            "from utils import greet\n\n\n"
            "def test_greet():\n"
            '    assert greet("Ада") == "Привет, Ада!"\n\n\n'
            'if __name__ == "__main__":\n'
            "    test_greet()\n"
            '    print("ok")\n'
        ),
        "README.md": "# Python-проект\n\nЗапуск: `python main.py`\n",
    },
    "node": {
        "index.js": (
            "const { sum } = require('./lib/math');\n\n"
            "console.log('2 + 3 =', sum(2, 3));\n"
        ),
        "lib/math.js": "function sum(a, b) {\n  return a + b;\n}\n\nmodule.exports = { sum };\n",
        "package.json": '{\n  "name": "app",\n  "version": "1.0.0",\n  "main": "index.js",\n  "scripts": { "start": "node index.js" }\n}\n',
        "README.md": "# Node.js-проект\n\nЗапуск: `node index.js`\n",
    },
    "web": {
        "index.html": (
            "<!doctype html>\n<html lang=\"ru\">\n<head>\n  <meta charset=\"utf-8\" />\n"
            "  <title>Страница</title>\n  <link rel=\"stylesheet\" href=\"style.css\" />\n</head>\n"
            "<body>\n  <h1>Привет!</h1>\n  <script src=\"app.js\"></script>\n</body>\n</html>\n"
        ),
        "style.css": "body {\n  font-family: system-ui, sans-serif;\n  margin: 2rem;\n}\n",
        "app.js": "document.querySelector('h1').textContent += ' JS работает.';\n",
    },
}
