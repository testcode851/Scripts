# -*- coding: utf-8 -*-
"""
Created on Fri Jul 24 09:20:23 2026

@author: u64746
"""

import logging
import textwrap

from data_retrieval import retrievers #trigger the init file to load all retrievers available
from data_retrieval.retrievers.retriever_registry import retriever_registry
from support.database_manager import DatabaseManager
#%%
def get_clean_docstring(method_obj, default_text="No description available."):
    """
    Safely retrieves and cleans up a method's docstring.
    """
    doc = getattr(method_obj, '__doc__', None)
    if not doc or not doc.strip():
        return default_text

    # Clean up indentation from multi-line docstrings
    return textwrap.dedent(doc).strip()

def synchronize_retriever_methods(db_manager):
    """
    Scans the retriever registry and adds any new methods discovered
    into the retriever methods database table. This script is non-destructive
    and will only add new entries, not update or delete existing ones.
    """
    RETRIEVER_METHODS_TABLE_NAME='retriever_methods'

    logging.info("Starting retriever method synchronization script.")


    # Step 2: Read all existing methods from the database to avoid duplicates
    try:
        logging.info("Fetching existing methods from retriever_methods table...")
        # Assuming get_all_rows returns a list of dicts or similar objects
        existing_rows = db_manager.get_all_rows_from_table(RETRIEVER_METHODS_TABLE_NAME)

        # Create a set of (retriever_name, method_name) tuples for fast lookups
        existing_methods_db = {
            (row['retriever_name'], row['method_name']) for row in existing_rows
        }
        logging.info(f"Found {len(existing_methods_db)} existing methods in the database.")

    except Exception as e:
        logging.error(f"Could not read from retriever methods table: {e}")
        return

    # Step 3: Go through all retrievers in the code registry
    logging.info("Scanning retriever registry for all defined methods...")

    new_methods_to_add = []

    # The registry stores {'retriever_name': RetrieverClass}
    for retriever_name, retriever_class in retriever_registry._registry.items():
        try:
            # We must create a temporary instance to access its properties.
            # Pass None for any dependencies like a db_connector.
            temp_instance = retriever_class()

            # Iterate through the methods defined in the concrete class
            for method_name, method_object in temp_instance.retrieval_methods.items():

                # Step 4: Check if this method already exists in the database
                if (retriever_name, method_name) in existing_methods_db:
                    continue # Skip if it's already there

                # If we reach here, it's a new method.
                class_name = retriever_class.__name__
                description = get_clean_docstring(method_object)

                new_method_data = {
                    "method_name": method_name,
                    "retriever_name": retriever_name, # The key from the registry
                    "description": description
                }
                new_methods_to_add.append(new_method_data)

                # Also add it to our set so we don't try to add it twice in one run
                existing_methods_db.add((retriever_name, method_name))

        except Exception as e:
            logging.error(f"Could not inspect retriever '{retriever_name}': {e}")
            continue

    # Step 5: Write the newly found methods to the database
    if not new_methods_to_add:
        logging.info("Synchronization complete. No new retriever methods found.")
        return

    logging.info(f"Found {len(new_methods_to_add)} new methods to add to the database.")

    try:
        # --- THIS IS THE KEY CHANGE ---
        # Call the single, generic insert method with the list of new method dicts.
        db_manager.insert_rows(table_name=RETRIEVER_METHODS_TABLE_NAME, data=new_methods_to_add)
        logging.info(f"Successfully synchronized {len(new_methods_to_add)} new methods.")
    except Exception as e:
        logging.error(f"An error occurred during the database write operation: {e}")

    logging.info(f"Synchronization complete.")


if __name__ == "__main__":

    from pathlib import Path
    import configparser
    import os
    from data_retrieval.support_functions import setup_logging

    # --- Load Application Configuration ---
    #  pick up the config file from the project structure
    # this may need to be updated to fetch from ENV variables but for now this is good
    parent_dir = Path(__file__).resolve().parents[1]
    config_path = os.path.join(parent_dir, 'config', 'config.ini')
    config = configparser.ConfigParser()
    if not config.read(config_path):
        print(f"FATAL: Configuration file not found or empty at '{config_path}'. Exiting.")

    # --- Set Up Logging ---
    setup_logging(config)

    logging.info("retriever database sync activated")
    #%%
    # Extract database parameters from config
    db_path = config.get('Database', 'path')
    db_driver = config.get('Database', 'driver')

    # Create the DatabaseManager first, as it's a dependency for the TemplateManager.
    # this object manages lookups from the database we connect to
    db_manager = DatabaseManager(db_path=db_path, db_driver=db_driver)


    # Ready to run the synchronization
    synchronize_retriever_methods(db_manager)
