build-RecipeFunction:
	python3.13 -m pip install --platform manylinux2014_x86_64 --only-binary=:all: --no-compile -r ai/requirements.txt -t "$(ARTIFACTS_DIR)"
	mkdir -p "$(ARTIFACTS_DIR)/ai" "$(ARTIFACTS_DIR)/backend/api"
	cp ai/*.py "$(ARTIFACTS_DIR)/ai/"
	printf '' > "$(ARTIFACTS_DIR)/ai/__init__.py"
	cp backend/api/jobs.py backend/api/workflow.py "$(ARTIFACTS_DIR)/backend/api/"
	printf '' > "$(ARTIFACTS_DIR)/backend/__init__.py"
	printf '' > "$(ARTIFACTS_DIR)/backend/api/__init__.py"
