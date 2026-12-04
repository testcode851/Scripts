# -*- coding: utf-8 -*-
"""
Created on Wed Jun  3 11:35:56 2026

@author: u64746
"""

# File: main.py
# This is the main entry point for the entire data pipeline application.

import truststore
truststore.inject_into_ssl()

import os
import logging
import configparser
import argparse
from pathlib import Path

# Import the core components of our application from their respective files
from data_retrieval.support_functions import setup_logging
from data_retrieval.managers import jinja_template_manager, retrieval_manager
from support import database_manager
#%%
# #get up some example things
# COMPANY_PK = 1656 #company we want to fetch against
# CONFIG_PK=38 #configuration entry we want to fetch

#test 2
COMPANY_PK=6 #3M
CONFIG_PK=39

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
logging.info("API retrieval pipeline activated")
#%%
# Extract database parameters from config
db_path = config.get('Database', 'path')
db_driver = config.get('Database', 'driver')
# Create the DatabaseManager first, as it's a dependency for the TemplateManager
# this object manages lookups from the database we connect to
db_mgr = database_manager.DatabaseManager(db_path=db_path, db_driver=db_driver)

# Create the template manager
# this object will parse configuration strings not covered by a basic string.format method
# and convert them into executable function calls to actually retrieve data
template_mgr = jinja_template_manager.JinjaTemplateManager(db_manager=db_mgr)
#%%
retriever_mgr = retrieval_manager.RetrievalManager(
                db_manager= db_mgr,
                template_manager=template_mgr
                    )
#%%
retriever_mgr.run_request(company_pk=COMPANY_PK,
                         data_config_pk=CONFIG_PK
                         )
