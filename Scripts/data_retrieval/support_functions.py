# -*- coding: utf-8 -*-
"""
Created on Fri Jun  5 13:35:10 2026

@author: u64746
"""
import pandas as pd
import logging
import configparser
from pathlib import Path

def setup_logging(config: configparser.ConfigParser) -> None:
    """
    Configures the application-wide logging system based on settings in the config file.

    Args:
        config (configparser.ConfigParser): The loaded configuration object.
    """
    try:
        log_file_path = config.get('Logging', 'log_file', fallback='logs/pipeline.log')
        log_level_str = config.get('Logging', 'log_level', fallback='INFO').upper()

        # Ensure the directory for the log file exists
        log_path = Path(log_file_path)
        log_path.parent.mkdir(parents=True, exist_ok=True)

        log_level = getattr(logging, log_level_str, logging.INFO)

        logging.basicConfig(
            level=log_level,
            format="%(asctime)s [%(levelname)s] - %(message)s",
            datefmt="%Y-%m-%d %H:%M:%S",
            handlers=[
                logging.FileHandler(log_path, mode='a'), # Append to the log file
                logging.StreamHandler()  # Also print logs to the console
            ]
        )
        logging.info("="*50)
        logging.info("Logging successfully initialized.")
        logging.info("="*50)

    except Exception as e:
        # If logging fails, print to console and exit. This is a critical failure.
        print(f"FATAL: Could not configure logging. Error: {e}")


def flatten_dict(d, parent_key="", sep="_"):
    """Recursively flattens nested dictionaries, joining keys with a separator."""
    items = []
    for k, v in d.items():
        new_key = f"{parent_key}{sep}{k}" if parent_key else k
        if isinstance(v, dict):
            items.extend(flatten_dict(v, new_key, sep=sep).items())
        else:
            items.append((new_key, v))
    return dict(items)


def unpack_dataset(node, parent_ctx=None):
    """Recursively traverses the data structure, distributing parent metadata

    down to child list elements until a flat representation is achieved.
    """
    if parent_ctx is None:
        parent_ctx = {}

    # Handle Top-level or nested lists
    if isinstance(node, list):
        results = []
        for item in node:
            results.extend(unpack_dataset(item, parent_ctx))
        return results

    # Handle dictionaries
    elif isinstance(node, dict):
        metadata = {}
        list_fields = {}

        # Separate metadata (scalars/dicts) from row-generating elements (lists)
        for k, v in node.items():
            if isinstance(v, list):
                list_fields[k] = v
            elif isinstance(v, dict):
                flat_dict = flatten_dict(v, parent_key=k)
                metadata.update(flat_dict)
            else:
                metadata[k] = v

        # Combine inherited metadata with local metadata
        current_ctx = {**parent_ctx, **metadata}

        # If there are no nested lists, this dictionary represents a leaf-level row
        if not list_fields:
            return [current_ctx]

        # If there are lists, duplicate current context down to each list item
        rows = []
        for list_key, list_val in list_fields.items():
            for item in list_val:
                rows.extend(unpack_dataset(item, current_ctx))
        return rows

    # Fallback for primitive/scalar nodes
    else:
        return [{**parent_ctx, "value": node}]

